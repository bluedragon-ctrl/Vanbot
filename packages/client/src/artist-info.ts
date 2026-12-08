import { FIGURE_GUIDANCE, MEDIUM_GUIDES, paintingMaterials, type Medium, type Paper, type StylePersona } from "@vanbot/shared";

/**
 * The artist's setup in a popup: what the painter is told about the artist,
 * and the medium and paper it will paint with under the current choices.
 */
export function showArtistInfo(
  dialog: HTMLDialogElement,
  style: StylePersona,
  chosen: { medium?: Medium; paper?: Paper; serverPaper?: Paper },
) {
  const m = paintingMaterials(style, chosen.medium);
  const paper = chosen.paper ?? chosen.serverPaper ?? m.paper;
  const body = dialog.querySelector<HTMLElement>(".artist-info-body")!;
  body.replaceChildren();

  dialog.querySelector(".artist-info-title")!.textContent = style.name;
  body.append(el("p", "hint", style.description));

  const ownMedium = [style.defaultMedium, style.own?.texture !== undefined ? `texture ${style.own.texture}` : "", style.own?.paper ? `${style.own.paper} paper` : ""]
    .filter(Boolean)
    .join(", ");
  const facts = el("dl", "artist-facts");
  fact(facts, "Own medium", ownMedium);
  fact(facts, "Painting now", `${m.medium}${m.texture !== undefined ? ` (texture ${m.texture})` : ""} on ${paper} paper${m.own ? "" : " (medium chosen by you)"}`);
  fact(facts, "Figures", style.figures);
  body.append(facts);

  section(body, "Vision", style.vision.trim() || "No particular style: a balanced, well-composed picture.");
  if (style.own?.notes) {
    section(body, `In ${style.defaultMedium}`, style.own.notes, m.own ? undefined : `Not used now: you chose ${m.medium}.`);
  }
  details(body, `Medium guide: ${m.medium}`, MEDIUM_GUIDES[m.medium].guidance);
  details(body, `People and animals: ${style.figures}`, FIGURE_GUIDANCE[style.figures]);

  dialog.showModal();
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function fact(dl: HTMLElement, term: string, value: string) {
  dl.append(el("dt", undefined, term), el("dd", undefined, value));
}

function section(parent: HTMLElement, title: string, text: string, note?: string) {
  parent.append(el("h3", undefined, title));
  if (note) parent.append(el("p", "hint", note));
  parent.append(renderGuidance(text));
}

function details(parent: HTMLElement, title: string, text: string) {
  const d = el("details");
  d.append(el("summary", undefined, title), renderGuidance(text));
  parent.append(d);
}

/** Guidance text: plain lines become paragraphs, "- " lines a list; `code` spans kept. */
function renderGuidance(text: string): HTMLElement {
  const out = el("div", "guidance");
  let list: HTMLUListElement | null = null;
  for (const raw of text.trim().split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("- ")) {
      list ??= out.appendChild(el("ul"));
      list.append(inline(el("li"), line.slice(2)));
    } else {
      list = null;
      out.append(inline(el("p"), line));
    }
  }
  return out;
}

function inline<T extends HTMLElement>(e: T, text: string): T {
  text.split("`").forEach((part, i) => {
    if (part) e.append(i % 2 ? el("code", undefined, part) : document.createTextNode(part));
  });
  return e;
}
