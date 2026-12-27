"use client";

import { Fragment, type CSSProperties, type ReactNode } from "react";
import type { CmsRichTextNode, CmsRichTextValue } from "@/lib/useCmsPage";
import { normalizeSafeCmsActionHref } from "@/lib/cmsUrl";
import styles from "./PublicPage.module.scss";

function renderText(node: CmsRichTextNode, key: string): ReactNode {
  let content: ReactNode = node.text ?? "";
  const format = typeof node.format === "number" ? node.format : 0;

  if (format & 1) content = <strong>{content}</strong>;
  if (format & 2) content = <em>{content}</em>;
  if (format & 4) content = <s>{content}</s>;
  if (format & 8) content = <u>{content}</u>;
  if (format & 16) content = <code>{content}</code>;
  if (format & 32) content = <sub>{content}</sub>;
  if (format & 64) content = <sup>{content}</sup>;

  return <Fragment key={key}>{content}</Fragment>;
}

const ALIGNMENTS = new Set(["left", "start", "center", "right", "end", "justify"]);

/** Alignment and indent that the editor toolbar sets on a whole block. */
function blockStyle(node: CmsRichTextNode): CSSProperties | undefined {
  const textAlign = ALIGNMENTS.has(String(node.format)) ? node.format as CSSProperties["textAlign"] : undefined;
  const marginInlineStart = node.indent && node.indent > 0 ? `${node.indent * 2}rem` : undefined;
  return textAlign || marginInlineStart ? { textAlign, marginInlineStart } : undefined;
}

function renderChildren(node: CmsRichTextNode, keyPrefix: string): ReactNode[] {
  return (node.children ?? []).map((child, index) => renderNode(child, `${keyPrefix}-${index}`, node));
}

function renderNode(node: CmsRichTextNode, key: string, parent?: CmsRichTextNode): ReactNode {
  switch (node.type) {
    case "root":
      return <Fragment key={key}>{renderChildren(node, key)}</Fragment>;
    case "text":
      return renderText(node, key);
    case "linebreak":
      return <br key={key} />;
    case "heading": {
      const allowedTags = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
      const tag = allowedTags.has(String(node.tag)) ? String(node.tag) : "h2";
      if (tag === "h1") return <h1 key={key} className={styles.cmsHeading1} style={blockStyle(node)}>{renderChildren(node, key)}</h1>;
      if (tag === "h3") return <h3 key={key} className={styles.cmsHeading3} style={blockStyle(node)}>{renderChildren(node, key)}</h3>;
      if (tag === "h4") return <h4 key={key} className={styles.cmsHeading3} style={blockStyle(node)}>{renderChildren(node, key)}</h4>;
      if (tag === "h5") return <h5 key={key} className={styles.cmsHeading3} style={blockStyle(node)}>{renderChildren(node, key)}</h5>;
      if (tag === "h6") return <h6 key={key} className={styles.cmsHeading3} style={blockStyle(node)}>{renderChildren(node, key)}</h6>;
      return <h2 key={key} className={styles.cmsHeading2} style={blockStyle(node)}>{renderChildren(node, key)}</h2>;
    }
    case "paragraph":
      return <p key={key} className={styles.cmsParagraph} style={blockStyle(node)}>{renderChildren(node, key)}</p>;
    case "quote":
      return <blockquote key={key} className={styles.cmsQuote} style={blockStyle(node)}>{renderChildren(node, key)}</blockquote>;
    case "horizontalrule":
      return <hr key={key} className={styles.cmsDivider} />;
    case "list": {
      const ordered = node.listType === "number" || node.tag === "ol";
      return ordered
        ? <ol key={key} className={styles.cmsList}>{renderChildren(node, key)}</ol>
        : <ul key={key} className={styles.cmsList}>{renderChildren(node, key)}</ul>;
    }
    case "listitem": {
      // The indent of an item is stored as a list inside an item of its own.
      if (node.children?.some((child) => child.type === "list")) {
        return <li key={key} className={styles.cmsNestedItem}>{renderChildren(node, key)}</li>;
      }
      const textAlign = blockStyle(node)?.textAlign;
      if (parent?.listType !== "check") {
        // The editor counts past the nested lists and may start from another number.
        const value = parent?.listType === "number" ? node.value : undefined;
        return <li key={key} value={value} style={{ textAlign }}>{renderChildren(node, key)}</li>;
      }
      return (
        <li key={key} className={styles.cmsCheckItem} style={{ textAlign }}>
          <input type="checkbox" checked={Boolean(node.checked)} disabled readOnly />
          {renderChildren(node, key)}
        </li>
      );
    }
    case "link":
    case "autolink": {
      const href = normalizeSafeCmsActionHref(node.fields?.url ?? node.url);
      if (!href) return <Fragment key={key}>{renderChildren(node, key)}</Fragment>;
      const newTab = Boolean(node.fields?.newTab);
      return (
        <a
          key={key}
          href={href}
          target={newTab ? "_blank" : undefined}
          rel={newTab ? "noreferrer noopener" : undefined}
        >
          {renderChildren(node, key)}
        </a>
      );
    }
    default:
      return <Fragment key={key}>{renderChildren(node, key)}</Fragment>;
  }
}

export function CmsRichText({ value }: { value: CmsRichTextValue | null | undefined }) {
  if (!value?.root) return null;
  return <div className={styles.cmsRichText}>{renderNode(value.root, "root")}</div>;
}
