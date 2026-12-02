import { useRef, useState } from "react";

const ACCEPTED_EXTENSIONS = new Set([
  ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".csv", ".pptx",
  ".txt", ".rtf", ".png", ".jpg", ".jpeg",
]);
const ACCEPT = [...ACCEPTED_EXTENSIONS].join(",");

export default function VSmartDocumentDropZone({
  onFiles,
  onError,
  disabled = false,
}: {
  onFiles: (files: File[]) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const acceptFiles = (files: File[]) => {
    const accepted = files.filter((file) =>
      ACCEPTED_EXTENSIONS.has(file.name.slice(file.name.lastIndexOf(".")).toLowerCase()),
    );
    const rejected = files.filter((file) => !accepted.includes(file));
    if (rejected.length) {
      onError(`Unsupported file type: ${rejected.map((file) => file.name).join(", ")}.`);
    }
    if (accepted.length) onFiles(accepted);
  };

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-label="Drop or browse ITB and valve specification documents"
      onClick={() => !disabled && fileInput.current?.click()}
      onKeyDown={(event) => {
        if (!disabled && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          fileInput.current?.click();
        }
      }}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (!disabled) acceptFiles(Array.from(event.dataTransfer.files));
      }}
      className={`glass-dropzone flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed bg-ink-950 p-8 text-center transition ${
        dragging ? "is-dragging border-[#9E0000] bg-[#4D0000]/15" : "border-[#4A4A4A]/50 hover:border-[#9E0000]"
      } ${disabled ? "pointer-events-none opacity-60" : ""}`}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        disabled={disabled}
        onChange={(event) => {
          acceptFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <p className="font-mono text-sm font-semibold text-paper-50">
        Drop ITB or Valve Specification Documents Here
      </p>
      <p className="mt-2 max-w-3xl font-sans text-xs leading-relaxed text-paper-200/70">
        Supports all standard formats: PDF, Word (.docx, .doc), Excel (.xlsx, .csv), PowerPoint (.pptx), Text (.txt, .rtf), and Images (.png, .jpg).
      </p>
      <button
        type="button"
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          fileInput.current?.click();
        }}
        className="mt-4 rounded-lg border border-[#9E0000]/60 px-4 py-2 font-mono text-[10px] font-semibold tracking-wide text-paper-50 transition hover:bg-[#4D0000]/50 disabled:opacity-50"
      >
        BROWSE FILES
      </button>
    </div>
  );
}
