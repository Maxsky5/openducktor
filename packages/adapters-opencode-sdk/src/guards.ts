import { z, type JSONType } from "zod";

type OpenCodeProtocolValue = JSONType;
export type OpenCodeProtocolObject = Record<string, OpenCodeProtocolValue>;

const opencodeProtocolValueSchema = z.json();
export const opencodeProtocolObjectSchema = z.record(z.string(), opencodeProtocolValueSchema);
