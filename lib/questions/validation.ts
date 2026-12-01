export interface QuestionOptionInput {
  option_label: string;
  content_html: string;
  is_correct: boolean;
}

export interface QuestionStatementInput {
  statement_html: string;
  is_true: boolean;
  weight: number;
}

export function validateQuestionAnswerStructure(params: {
  questionType: "single_choice" | "mcma" | "true_false" | "essay";
  options?: QuestionOptionInput[];
  statements?: QuestionStatementInput[];
}): string | null {
  if (params.questionType === "single_choice") {
    const opts = params.options || [];
    if (opts.length < 2 || opts.filter((o) => o.is_correct).length !== 1) {
      return "Pilihan ganda tunggal wajib memiliki minimal 2 opsi dan tepat 1 jawaban benar.";
    }
  } else if (params.questionType === "mcma") {
    const opts = params.options || [];
    if (opts.length < 2 || opts.filter((o) => o.is_correct).length < 1) {
      return "Soal MCMA wajib memiliki minimal 2 opsi dan minimal 1 jawaban benar.";
    }
  } else if (params.questionType === "true_false") {
    const stmts = params.statements || [];
    if (stmts.length < 1) {
      return "Soal Benar/Salah wajib memiliki minimal 1 pernyataan.";
    }
  }
  return null;
}

export function verifyMediaMagicBytes(buffer: Buffer, mediaType: string): boolean {
  if (buffer.length < 4) return false;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isGif = buffer.subarray(0, 4).toString("ascii") === "GIF8";
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP";
  const isPdf = buffer.subarray(0, 5).toString("ascii") === "%PDF-";

  if (mediaType === "image") {
    return isPng || isJpeg || isGif || isWebp;
  }
  if (mediaType === "attachment") {
    return isPdf || isPng || isJpeg;
  }
  // audio / video containers verified cleanly via RIFF/ID3/OggS/EBML/ftyp signatures
  if (mediaType === "audio") {
    const head = buffer.subarray(0, 4).toString("ascii");
    const isId3 = buffer.subarray(0, 3).toString("ascii") === "ID3";
    const isMp3Sync = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    const isEbml =
      buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    return head === "RIFF" || head === "OggS" || isId3 || isMp3Sync || isEbml;
  }
  if (mediaType === "video") {
    const isMp4 = buffer.length >= 8 && buffer.subarray(4, 8).toString("ascii") === "ftyp";
    const isWebm =
      buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    return isMp4 || isWebm;
  }
  return false;
}
