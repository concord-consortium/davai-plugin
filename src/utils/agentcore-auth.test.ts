import { webcrypto } from "crypto";
import { TextEncoder as NodeTextEncoder } from "util";
import { buildPresignParts, getAgentCoreConnectUrl } from "./agentcore-auth";

// The expected canonical request below is byte-for-byte what botocore's
// SigV4QueryAuth produced for these exact inputs (captured from a live run against
// the staging stack, where the resulting signature was accepted by the AgentCore
// data plane). If this test fails, the presigned URL will 403 with a signature
// mismatch — do not "fix" the expectation without re-verifying against botocore.
describe("buildPresignParts", () => {
  const parts = buildPresignParts({
    host: "bedrock-agentcore.us-east-1.amazonaws.com",
    runtimeArn: "arn:aws:bedrock-agentcore:us-east-1:816253370536:runtime/davai_agentcore_staging-guJgof856F",
    accessKeyId: "AKIDEXAMPLE",
    sessionToken: "TOKENTOKEN",
    sessionId: "smoke-fixed-00000000000000000000",
    region: "us-east-1",
    amzDate: "20260807T133925Z",
    expires: 300,
  });

  it("matches botocore's canonical request byte-for-byte", () => {
    expect(parts.canonicalRequest).toBe(
      [
        "GET",
        "/runtimes/arn%253Aaws%253Abedrock-agentcore%253Aus-east-1%253A816253370536%253Aruntime%252Fdavai_agentcore_staging-guJgof856F/ws",
        "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20260807%2Fus-east-1%2Fbedrock-agentcore%2Faws4_request&X-Amz-Date=20260807T133925Z&X-Amz-Expires=300&X-Amz-Security-Token=TOKENTOKEN&X-Amz-SignedHeaders=host&X-Amzn-Bedrock-AgentCore-Runtime-Session-Id=smoke-fixed-00000000000000000000",
        "host:bedrock-agentcore.us-east-1.amazonaws.com\n",
        "host",
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ].join("\n")
    );
  });

  it("request path is single-encoded while the canonical path is double-encoded", () => {
    expect(parts.requestPath).toContain("%3A");
    expect(parts.requestPath).not.toContain("%253A");
    expect(parts.canonicalPath).toContain("%253A");
  });
});

describe("buildPresignParts with a qualifier", () => {
  const opts = {
    host: "bedrock-agentcore.us-east-1.amazonaws.com",
    runtimeArn: "arn:aws:bedrock-agentcore:us-east-1:612297603577:runtime/davai_agentcore_production-TFK1Yl3Aea",
    accessKeyId: "AKIDEXAMPLE",
    sessionToken: "TOKENTOKEN",
    sessionId: "smoke-fixed-00000000000000000000",
    region: "us-east-1",
    amzDate: "20260807T133925Z",
    expires: 300,
  };

  it("signs the qualifier as the last query parameter", () => {
    const parts = buildPresignParts({ ...opts, qualifier: "production" });
    // Sorted by byte value, so lowercase "qualifier" follows the "X-Amz" parameters.
    expect(parts.canonicalQuery).toMatch(/&X-Amzn-Bedrock-AgentCore-Runtime-Session-Id=[^&]+&qualifier=production$/);
    expect(parts.canonicalRequest).toContain("&qualifier=production\n");
  });

  it("leaves the qualifier out when none is given", () => {
    expect(buildPresignParts(opts).canonicalQuery).not.toContain("qualifier");
  });
});

describe("getAgentCoreConnectUrl with a wrong local clock", () => {
  const HOUR = 3600_000;
  const AWS_TIME = Date.parse("2026-12-22T18:00:00Z");
  const saved = { fetch: global.fetch, crypto: global.crypto, TextEncoder: global.TextEncoder };
  const setGlobal = (name: string, value: unknown) =>
    Object.defineProperty(global, name, { value, configurable: true, writable: true });

  let awsTime: number;
  let sendDate: boolean;
  let stsCalls: number;
  let poolCount = 0;
  let config: any;

  beforeEach(() => {
    jest.useFakeTimers();
    awsTime = AWS_TIME;
    sendDate = true;
    stsCalls = 0;
    // Credentials are cached per identity pool, so each test uses its own.
    config = {
      region: "us-east-1", identityPoolId: `pool-${poolCount++}`, unauthRoleArn: "role", runtimeArn: "arn",
    };
    setGlobal("crypto", webcrypto);
    setGlobal("TextEncoder", NodeTextEncoder);
    setGlobal("fetch", jest.fn(async (url: string) => {
      if (!url.includes("//sts.")) return { ok: true, json: async () => ({ IdentityId: "id", Token: "token" }) };
      stsCalls++;
      const expiration = new Date(awsTime + HOUR).toISOString();
      return {
        ok: true,
        headers: { get: () => (sendDate ? new Date(awsTime).toUTCString() : null) },
        text: async () => "<AccessKeyId>AK</AccessKeyId><SecretAccessKey>SK</SecretAccessKey>" +
          `<SessionToken>ST</SessionToken><Expiration>${expiration}</Expiration>`,
      };
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
    Object.entries(saved).forEach(([name, value]) => setGlobal(name, value));
  });

  const signedDate = async () =>
    new URL(await getAgentCoreConnectUrl(config, "session")).searchParams.get("X-Amz-Date");

  it.each([["ahead", 3 * HOUR], ["behind", -3 * HOUR], ["correct", 0]])(
    "signs with AWS's time when the clock is %s", async (_label, error) => {
      jest.setSystemTime(AWS_TIME + error);
      expect(await signedDate()).toBe("20261222T180000Z");
    });

  it("reuses cached credentials, and keeps correcting, as time passes", async () => {
    jest.setSystemTime(AWS_TIME + 3 * HOUR);
    await signedDate();
    jest.advanceTimersByTime(10 * 60_000);
    expect(await signedDate()).toBe("20261222T181000Z");
    expect(stsCalls).toBe(1);
  });

  it("measures the clock again after the user corrects it", async () => {
    jest.setSystemTime(AWS_TIME + 3 * HOUR);
    await signedDate();
    jest.setSystemTime(AWS_TIME);
    expect(await signedDate()).toBe("20261222T180000Z");
    expect(stsCalls).toBe(2);
  });

  it("falls back to the local clock when AWS's time can't be read", async () => {
    sendDate = false;
    jest.setSystemTime(AWS_TIME);
    expect(await signedDate()).toBe("20261222T180000Z");
  });
});
