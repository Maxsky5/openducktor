import { describe, expect, test } from "bun:test";
import { readCitationRouteParams, toCitationRouteParams } from "./citation-params";

describe("citation route params", () => {
  test("give back an owner key and a passage unchanged", () => {
    for (const citation of [
      {
        citeTo: "openducktor:chat-citations:v1:ws:id|opencode|%2FUsers%2Fsam%2Frepo",
        mark: { quote: "50% faster + safer / smaller", occurrence: 1 },
        artifactId: "artifact/1%2F+",
      },
      {
        citeTo: "Café — naïve 🦆",
        mark: { quote: "Café — naïve 🦆", occurrence: 0 },
        artifactId: "free-1",
      },
    ]) {
      const params = toCitationRouteParams(citation);
      expect(params.citeTo).toMatch(/^[\w-]*$/);
      expect(params.mark).toMatch(/^[\w-]*$/);
      expect(params.artifactId).toMatch(/^[\w-]*$/);
      expect(readCitationRouteParams(params)).toEqual(citation);
    }
  });

  test("keep the base64url text of the JSON selector", () => {
    const mark = { quote: "The second step", occurrence: 1 };
    expect(toCitationRouteParams({ mark }).mark).toBe(
      Buffer.from(JSON.stringify(mark)).toString("base64url"),
    );
  });

  test("leave out the values that are not set", () => {
    expect(toCitationRouteParams({})).toEqual({});
    expect(toCitationRouteParams({ citeTo: null, mark: null, artifactId: null })).toEqual({});
  });

  test("read no value from a missing or broken param", () => {
    const encode = (text: string) => Buffer.from(text).toString("base64url");
    expect(readCitationRouteParams({})).toEqual({ citeTo: null, mark: null, artifactId: null });
    expect(readCitationRouteParams({ citeTo: "", mark: "%%%", artifactId: "%%%" })).toEqual({
      citeTo: null,
      mark: null,
      artifactId: null,
    });
    for (const mark of [
      "{not json",
      JSON.stringify({ quote: "", occurrence: 0 }),
      JSON.stringify({ quote: "a", occurrence: -1 }),
    ]) {
      expect(readCitationRouteParams({ mark: encode(mark) }).mark).toBeNull();
    }
  });
});
