export type VideoSource =
  | { kind: "bilibili" | "youtube"; url: string }
  | { kind: "local"; path: string };

const localAudioExtensions = [
  "mp3",
  "wav",
  "m4a",
  "aac",
  "flac",
  "ogg",
  "oga",
  "opus",
  "wma",
  "aiff",
  "aif",
  "m4b",
];

export const localMediaExtensions = [
  "mp4",
  "mkv",
  "webm",
  "mov",
  "m4v",
  "avi",
  ...localAudioExtensions,
];

export function isLocalAudio(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return (
    dot >= 0 && localAudioExtensions.includes(path.slice(dot + 1).toLowerCase())
  );
}

export function parseVideoLink(input: string): VideoSource | null {
  for (const [link] of input.matchAll(
    /https:\/\/[^\s<>"'()「」『』【】《》（），。！？、；：]+/gi,
  )) {
    const source = parseHttpsVideoLink(link.replace(/[.,;!\]}]+$/, ""));
    if (source) return source;
  }
  return null;
}

function parseHttpsVideoLink(value: string): VideoSource | null {
  const url = URL.parse(value);

  if (!url || url.protocol !== "https:" || url.username || url.password) {
    return null;
  }

  const host = url.hostname.toLowerCase();

  if (
    host === "bilibili.com" ||
    host.endsWith(".bilibili.com") ||
    host === "b23.tv"
  ) {
    return { kind: "bilibili", url: url.href };
  }

  if (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtu.be"
  ) {
    return { kind: "youtube", url: url.href };
  }

  return null;
}
