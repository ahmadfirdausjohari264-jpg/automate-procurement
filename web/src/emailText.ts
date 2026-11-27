export function sanitizeEmailText(value: string): string {
  let text = value || "";
  for (let index = 0; index < 3; index += 1) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded === text) break;
      text = decoded;
    } catch {
      break;
    }
  }
  text = text.replace(/\+/g, " ").replace(/\r\n?/g, "\n");
  const lines = text.split("\n").map((rawLine) => {
    let line = rawLine.trim();
    line = line.replace(/^(?:(?:\+)\s*){2,}-*\s*|^(?:-\s*){2,}\+*\s*|^\+\-+\s*|^-+\+\s*|^\+[-+]*\s*|^[-+]\s+/, "");
    if (/^[-•]\s*/.test(line)) {
      line = "- " + line.replace(/^[-•]\s*/, "").trim();
    }
    return line;
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+/g, " ").trim();
}

export function encodeMailtoValue(value: string): string {
  const sanitized = sanitizeEmailText(value).replace(/\r\n?/g, "\n");
  const withOutlookLineBreaks = sanitized.replace(/\n/g, "\r\n");
  return encodeURIComponent(withOutlookLineBreaks).replace(/\+/g, "%20");
}
