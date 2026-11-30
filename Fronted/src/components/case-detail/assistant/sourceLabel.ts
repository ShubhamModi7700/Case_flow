import type { AssistantSource } from "../../../services/ai";
import { unavailableSourceText } from "../../sources/UnavailableSource";

/** File name of a source, or the "nicht mehr verfügbar" note when its text section is gone (audit 3.9). */
export function sourceLabel(source: AssistantSource): string {
  return source.source_unavailable
    ? unavailableSourceText(source.filename, source.unavailable_reason)
    : source.filename;
}
