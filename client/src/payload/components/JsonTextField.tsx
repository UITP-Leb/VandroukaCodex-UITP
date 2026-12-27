"use client";

import { useEffect, useRef, useState } from "react";
import { TextareaInput, useField } from "@payloadcms/ui";
import { formatJsonFieldText, parseJsonFieldText, validateJsonObjectField } from "../lib/jsonObjectField";

type Props = {
  path?: string;
  field?: {
    name?: string;
    label?: string;
    admin?: { description?: string; readOnly?: boolean };
  };
  readOnly?: boolean;
};

/**
 * Payload's own JSON field loads its code editor from a public CDN, which the
 * content security policy blocks: the editor never appears and the field stays
 * empty. A plain textarea needs no third-party script.
 */
export default function JsonTextField({ path, field, readOnly }: Props) {
  const resolvedPath = path || field?.name || "json";
  const { value, setValue, errorMessage, valid, disabled } = useField<unknown>({
    path: resolvedPath,
    validate: validateJsonObjectField,
  });
  const [text, setText] = useState(() => formatJsonFieldText(value));
  const ownValue = useRef<unknown>(value);

  // Follow values that arrive from outside: a saved document or a reset form.
  // What the editor is typing keeps its own spacing.
  useEffect(() => {
    if (JSON.stringify(value ?? null) === JSON.stringify(ownValue.current ?? null)) return;
    ownValue.current = value;
    setText(formatJsonFieldText(value));
  }, [value]);

  return (
    <TextareaInput
      path={resolvedPath}
      label={field?.label ?? "JSON"}
      description={field?.admin?.description}
      readOnly={Boolean(readOnly || field?.admin?.readOnly || disabled)}
      rows={12}
      placeholder={'{ "en": { "title": "…", "excerpt": "…", "content": "…" } }'}
      showError={valid === false && Boolean(errorMessage)}
      value={text}
      onChange={(event) => {
        const next = parseJsonFieldText(event.target.value);
        setText(event.target.value);
        ownValue.current = next;
        setValue(next);
      }}
    />
  );
}
