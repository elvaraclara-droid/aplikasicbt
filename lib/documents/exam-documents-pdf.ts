import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  chunkItemsForPages,
  formatExamWindowLabel,
  type PrintableDocumentPayload,
} from "@/lib/documents/exam-documents";
import { fitInsideBox, type SchoolLogoAsset } from "@/lib/schools/logo";

function clampPdfText(doc: jsPDF, text: string, maxWidth: number): string {
  const clean = (text || "-").replace(/\s+/g, " ").trim();
  const lines = doc.splitTextToSize(clean, maxWidth) as string[];
  return lines[0] || "-";
}

function drawSchoolLogoInBox(
  doc: jsPDF,
  logoAsset: SchoolLogoAsset | null,
  x: number,
  y: number,
  maxW: number,
  maxH: number
): number {
  if (!logoAsset) return 0;
  const box = fitInsideBox(logoAsset.dimensions, maxW, maxH);
  doc.addImage(
    logoAsset.buffer.toString("base64"),
    logoAsset.type === "png" ? "PNG" : "JPEG",
    x,
    y + (maxH - box.height) / 2,
    box.width,
    box.height
  );
  return box.width;
}

/**
 * Generates an A4 Portrait printable PDF with 6 CBT Exam Cards per page (2x3 grid).
 * Intentionally omits student plaintext passwords (passwords are never stored in DB).
 */
export function buildExamCardsPdfBuffer(
  payload: PrintableDocumentPayload,
  logoAsset: SchoolLogoAsset | null
): Uint8Array {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pages = chunkItemsForPages(payload.participants, 6);

  if (pages.length === 0) {
    doc.setFontSize(12);
    doc.text("Tidak ada data peserta untuk dicetak.", 14, 24);
    return new Uint8Array(doc.output("arraybuffer"));
  }

  const marginX = 10;
  const marginY = 10;
  const colGap = 6;
  const rowGap = 6;
  const cardW = 92;
  const cardH = 88;
  const hostLabel = payload.appLoginUrl.replace(/^https?:\/\//i, "");

  pages.forEach((cards, pageIdx) => {
    if (pageIdx > 0) doc.addPage();

    // Subtle cut guides between columns/rows
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern([1.5, 1.5], 0);
    doc.line(marginX + cardW + colGap / 2, 6, marginX + cardW + colGap / 2, 291);
    doc.line(6, marginY + cardH + rowGap / 2, 204, marginY + cardH + rowGap / 2);
    doc.line(6, marginY + cardH * 2 + rowGap * 1.5, 204, marginY + cardH * 2 + rowGap * 1.5);
    doc.setLineDashPattern([], 0);

    cards.forEach((student, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = marginX + col * (cardW + colGap);
      const y = marginY + row * (cardH + rowGap);

      // Card border
      doc.setDrawColor(30, 58, 138);
      doc.setLineWidth(0.35);
      doc.roundedRect(x, y, cardW, cardH, 2, 2, "S");

      // Header band
      doc.setFillColor(239, 246, 255);
      doc.roundedRect(x + 0.3, y + 0.3, cardW - 0.6, 14, 1.8, 1.8, "F");

      const logoW = drawSchoolLogoInBox(doc, logoAsset, x + 2.5, y + 2.1, 10, 10);
      const hdrX = x + (logoW > 0 ? 3.5 + logoW + 2 : 3.5);
      const hdrMaxW = x + cardW - 3 - hdrX;

      doc.setTextColor(15, 23, 42);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.text(clampPdfText(doc, payload.school.name.toUpperCase(), hdrMaxW), hdrX, y + 6);

      doc.setTextColor(30, 58, 138);
      doc.setFontSize(7);
      doc.text("KARTU PESERTA UJIAN CBT", hdrX, y + 10.5);

      doc.setDrawColor(191, 219, 254);
      doc.setLineWidth(0.25);
      doc.line(x, y + 14.5, x + cardW, y + 14.5);

      // Detail rows
      let cy = y + 19;
      const labelX = x + 3.5;
      const colonX = x + 24;
      const valX = x + 26;
      const valMaxW = cardW - 29;

      const drawField = (
        label: string,
        value: string,
        opts?: { bold?: boolean; mono?: boolean; color?: [number, number, number] }
      ) => {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.2);
        doc.setTextColor(71, 85, 105);
        doc.text(label, labelX, cy);
        doc.text(":", colonX, cy);
        doc.setFont(opts?.mono ? "courier" : "helvetica", opts?.bold ? "bold" : "normal");
        doc.setTextColor(...(opts?.color || [15, 23, 42]));
        doc.text(clampPdfText(doc, value, valMaxW), valX, cy);
        cy += 4.5;
      };

      drawField("Nama", student.fullName, { bold: true });
      drawField(
        "NIS / NISN",
        `${student.nis}${student.nisn ? ` / ${student.nisn}` : ""}`
      );
      drawField("Kelas", student.className);
      drawField("Username", student.username, {
        bold: true,
        mono: true,
        color: [30, 58, 138],
      });
      drawField("Password", ".................. (lihat kartu akun)");

      if (payload.exam) {
        drawField("Ujian", `${payload.exam.title} (${payload.exam.subjectName})`);
        const schedStarts = payload.session?.startsAt || payload.exam.startsAt;
        const schedEnds = payload.session?.endsAt || payload.exam.endsAt;
        drawField(
          "Jadwal",
          `${student.sessionName || payload.session?.name || "Sesi"} | ${formatExamWindowLabel(
            schedStarts,
            schedEnds,
            payload.timeZone
          )}`
        );
        const effectiveRoom = payload.roomLabel || student.roomName || payload.session?.roomName;
        const roomSeat = [
          effectiveRoom ? `Ruang ${effectiveRoom}` : null,
          student.seatNumber ? `Kursi ${student.seatNumber}` : null,
        ]
          .filter(Boolean)
          .join(" • ");
        if (roomSeat) {
          drawField("Ruang/Kursi", roomSeat);
        }
      } else if (payload.roomLabel) {
        drawField("Ruang", payload.roomLabel);
      }

      // Bottom section: 3x4 photo box + login URL & panitia sign
      const boxY = y + 61;
      doc.setDrawColor(148, 163, 184);
      doc.setLineWidth(0.25);
      doc.setLineDashPattern([1, 1], 0);
      doc.rect(x + 3.5, boxY, 16, 22, "S");
      doc.setLineDashPattern([], 0);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6);
      doc.setTextColor(100, 116, 139);
      doc.text("Pas Foto", x + 11.5, boxY + 10, { align: "center" });
      doc.text("3 x 4", x + 11.5, boxY + 13.5, { align: "center" });

      const footX = x + 22.5;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.2);
      doc.setTextColor(71, 85, 105);
      doc.text(clampPdfText(doc, `Portal: ${hostLabel}`, 40), footX, boxY + 4);
      doc.text("Token dibagikan pengawas ruang.", footX, boxY + 8);

      const signX = x + cardW - 19;
      doc.setTextColor(15, 23, 42);
      doc.text("Panitia Ujian,", signX, boxY + 11, { align: "center" });
      doc.text("( ..................... )", signX, boxY + 21, { align: "center" });
    });
  });

  return new Uint8Array(doc.output("arraybuffer"));
}

/**
 * Generates an A4 Portrait Attendance Sheet (Daftar Hadir Peserta Ujian / Siswa)
 * with official school Kop, zig-zag signature rows, and proctor sign-off block.
 */
export function buildAttendanceSheetPdfBuffer(
  payload: PrintableDocumentPayload,
  logoAsset: SchoolLogoAsset | null
): Uint8Array {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageW = 210;

  // Kop Sekolah
  let textX = 14;
  const logoW = drawSchoolLogoInBox(doc, logoAsset, 14, 10, 18, 18);
  if (logoW > 0) {
    textX = 14 + logoW + 5;
  }

  doc.setTextColor(15, 23, 42);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(clampPdfText(doc, payload.school.name.toUpperCase(), pageW - textX - 14), textX, 15);

  const subIdentity = [
    payload.school.address,
    payload.school.city,
    payload.school.npsn ? `NPSN: ${payload.school.npsn}` : null,
  ]
    .filter(Boolean)
    .join(" • ");
  if (subIdentity) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(clampPdfText(doc, subIdentity, pageW - textX - 14), textX, 20);
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(30, 58, 138);
  doc.text(
    payload.exam
      ? "DAFTAR HADIR PESERTA UJIAN CBT"
      : "DAFTAR HADIR SISWA PER KELAS",
    textX,
    26.5
  );

  doc.setDrawColor(30, 58, 138);
  doc.setLineWidth(0.7);
  doc.line(14, 31, pageW - 14, 31);
  doc.setLineWidth(0.2);
  doc.line(14, 32.2, pageW - 14, 32.2);

  // Metadata summary
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  const leftMeta: Array<[string, string]> = payload.exam
    ? [
        ["Ujian / Mapel", `${payload.exam.title} (${payload.exam.subjectName})`],
        [
          "Sesi & Jadwal",
          `${payload.session?.name || "Semua Sesi"} • ${formatExamWindowLabel(
            payload.session?.startsAt || payload.exam.startsAt,
            payload.session?.endsAt || payload.exam.endsAt,
            payload.timeZone
          )}`,
        ],
      ]
    : [
        [
          "Kelas",
          payload.targetClass
            ? `${payload.targetClass.name} (${payload.targetClass.code})`
            : "Seluruh Kelas Aktif",
        ],
        ["Keterangan", "Daftar Hadir Resmi Siswa"],
      ];

  const resolvedRoom =
    payload.roomLabel || payload.session?.roomName || "-";
  const rightMeta: Array<[string, string]> = [
    [payload.exam ? "Ruang Ujian" : "Kode Sekolah", payload.exam ? resolvedRoom : payload.school.code],
    ["Jumlah Peserta", `${payload.participants.length} siswa`],
  ];

  let my = 38;
  leftMeta.forEach(([k, v]) => {
    doc.setFont("helvetica", "bold");
    doc.text(k, 14, my);
    doc.text(":", 40, my);
    doc.setFont("helvetica", "normal");
    doc.text(clampPdfText(doc, v, 76), 42.5, my);
    my += 5.2;
  });

  let ry = 38;
  rightMeta.forEach(([k, v]) => {
    doc.setFont("helvetica", "bold");
    doc.text(k, 124, ry);
    doc.text(":", 151, ry);
    doc.setFont("helvetica", "normal");
    doc.text(clampPdfText(doc, v, 42), 153.5, ry);
    ry += 5.2;
  });

  const fifthHeader = payload.exam ? "Kursi / User" : "Username";

  autoTable(doc, {
    startY: 51,
    margin: { top: 14, left: 14, right: 14, bottom: 16 },
    theme: "grid",
    head: [
      ["No", "NIS / NISN", "Nama Lengkap", "Kelas", fifthHeader, "Tanda Tangan", "Ket."],
    ],
    body: payload.participants.map((p, idx) => [
      String(idx + 1),
      p.nisn ? `${p.nis}\n(${p.nisn})` : p.nis,
      p.fullName,
      p.className,
      payload.exam
        ? p.seatNumber
          ? `${p.seatNumber}\n${p.username}`
          : p.username
        : p.username,
      "",
      payload.includeLiveStatus ? p.attemptStatus || "" : "",
    ]),
    styles: {
      fontSize: 8,
      cellPadding: 2.4,
      textColor: [15, 23, 42],
      lineColor: [203, 213, 225],
      valign: "middle",
    },
    headStyles: {
      fillColor: [30, 58, 138],
      textColor: 255,
      fontStyle: "bold",
      halign: "center",
    },
    columnStyles: {
      0: { cellWidth: 10, halign: "center" },
      1: { cellWidth: 27 },
      2: { cellWidth: "auto" },
      3: { cellWidth: 23 },
      4: { cellWidth: 25 },
      5: { cellWidth: 42 },
      6: { cellWidth: 20, halign: "center" },
    },
    didDrawCell: (data) => {
      if (data.section === "body" && data.column.index === 5) {
        const rowNumber = data.row.index + 1;
        const isOdd = rowNumber % 2 === 1;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(71, 85, 105);
        const signX = isOdd
          ? data.cell.x + 2.5
          : data.cell.x + data.cell.width * 0.48;
        const signY = data.cell.y + data.cell.height / 2 + 1;
        doc.text(`${rowNumber}. ...............`, signX, signY);
      }
    },
  });

  const finalY =
    (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable
      ?.finalY ?? 80;

  let footY = finalY + 8;
  if (footY > 240) {
    doc.addPage();
    footY = 20;
  }

  // Summary box on left
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.3);
  doc.rect(14, footY, 84, 30, "S");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text("Rekap Kehadiran & Berita Acara", 17, footY + 5.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.text(`Terdaftar : ${payload.participants.length} siswa`, 17, footY + 11.5);
  doc.text("Hadir     : .............. siswa", 17, footY + 16.5);
  doc.text("Tidak Hadir : ........... siswa", 17, footY + 21.5);
  doc.text("Catatan   : ...............................", 17, footY + 26.5);

  // Signature block on right
  const cityPrefix = payload.school.city ? `${payload.school.city}, ` : "";
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.text(`${cityPrefix}.........................`, 132, footY + 4);
  doc.text("Pengawas Ruang,", 132, footY + 9);
  doc.text("( .................................... )", 132, footY + 27);
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text("NIP / Username: ......................", 132, footY + 31.5);

  return new Uint8Array(doc.output("arraybuffer"));
}
