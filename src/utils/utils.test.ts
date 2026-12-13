import { formatElapsedTime, formatJsonMessage } from "./utils";

describe("formatJsonMessage", () => {
  it("formats plain values as indented JSON", () => {
    expect(formatJsonMessage({ a: 1 })).toBe('{\n  "a": 1\n}');
  });

  it("includes an Error's name and message", () => {
    expect(JSON.parse(formatJsonMessage(new TypeError("WebSocket connection failed"))))
      .toEqual({ name: "TypeError", message: "WebSocket connection failed" });
  });
});

describe("formatElapsedTime", () => {
  it("formats whole and fractional seconds to 2 decimals with a unit", () => {
    expect(formatElapsedTime(4234)).toBe("4.23 s");
  });

  it("formats sub-second durations with a leading zero", () => {
    expect(formatElapsedTime(850)).toBe("0.85 s");
  });

  it("formats zero", () => {
    expect(formatElapsedTime(0)).toBe("0.00 s");
  });

  it("formats large durations", () => {
    expect(formatElapsedTime(60000)).toBe("60.00 s");
  });
});
