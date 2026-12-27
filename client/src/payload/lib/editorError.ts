import { APIError } from "payload";

/** A refusal for the editor. Payload hides the text of a plain Error behind "Something went wrong." */
export function editorError(message: string): APIError {
  return new APIError(message, 400, null, true);
}
