import { describe, expect, test } from "bun:test";
import { readAttachmentValidationError } from "@openducktor/core";
import { toCodexTurnInputList } from "./codex-user-inputs";
import { CodexModels, toCatalog } from "./model-catalog";
import type { CodexAppServerClient, CodexModelListResponse } from "./types";

const createModelListResponse = (inputModalities: string[]): CodexModelListResponse => ({
  data: [
    {
      id: "gpt-5",
      model: "gpt-5",
      displayName: "GPT-5",
      description: "GPT-5 model",
      hidden: false,
      supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced" }],
      defaultReasoningEffort: "medium",
      inputModalities,
      supportsPersonality: true,
      isDefault: true,
      serviceTiers: [],
    },
  ],
  nextCursor: null,
});

describe("Codex model catalog mapping", () => {
  test("maps advertised service tiers above default to speed levels", () => {
    const response = createModelListResponse(["text"]);
    response.data[0]!.serviceTiers = [
      { id: "default", name: "Standard", description: "Standard processing" },
      { id: "priority", name: "Fast", description: "Fast processing" },
    ];

    expect(toCatalog(response).models[0]?.speedLevels).toEqual([
      { id: "priority", label: "Fast", description: "Fast processing" },
    ]);
    expect(toCatalog(createModelListResponse(["text"])).models[0]?.speedLevels).toBeUndefined();
  });

  test("maps Codex image input modality to image attachment support", () => {
    const catalog = toCatalog(createModelListResponse(["text", "image"]));

    expect(catalog.models[0]?.attachmentSupport).toEqual({
      image: true,
      audio: false,
      video: false,
      pdf: false,
    });
  });

  test("does not advertise image attachment support for text-only Codex models", () => {
    const catalog = toCatalog(createModelListResponse(["text"]));

    expect(catalog.models[0]?.attachmentSupport).toEqual({
      image: false,
      audio: false,
      video: false,
      pdf: false,
    });
  });

  test("accepts only native audio formats in the picker and at the transport boundary", () => {
    const support = toCatalog(createModelListResponse(["text", "audio"])).models[0]
      ?.attachmentSupport;
    const encode = (path: string) =>
      toCodexTurnInputList([
        { kind: "attachment", attachment: { kind: "audio", name: "voice.wav", path, id: "voice" } },
      ]);
    for (const name of ["a.WAV", "a.mp3", "a.m4a", "a.webm", "a.ogg"]) {
      expect(readAttachmentValidationError({ kind: "audio", name }, support)).toBeNull();
      expect(encode(name)).toEqual([{ type: "localAudio", path: name }]);
    }
    for (const name of ["a.flac", "a.aac", "a.oga", "a.opus", "unnamed"]) {
      expect(
        readAttachmentValidationError({ kind: "audio", name, mime: "audio/ogg" }, support),
      ).toContain(".wav");
      expect(() => encode(name)).toThrow(".wav");
    }
  });

  test("rejects a speed that the model does not advertise", async () => {
    const response = createModelListResponse(["text"]);
    response.data[0]!.serviceTiers = [{ id: "priority", name: "Fast", description: "Fast" }];
    const client: CodexAppServerClient = { modelList: async () => response };
    const model = { providerId: "codex", modelId: "gpt-5" };

    await expect(
      new CodexModels().validate(client, "runtime", { ...model, speed: "priority" }),
    ).resolves.toEqual({
      catalog: response,
      defaultReasoningEffort: response.data[0]!.defaultReasoningEffort,
    });
    await expect(
      new CodexModels().validate(client, "runtime", { ...model, speed: "flex" }),
    ).rejects.toThrow("does not support service tier 'flex'");
  });
});
