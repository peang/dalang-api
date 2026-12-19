import { ACTION_KINDS, ACTION_LABEL, type Approval, type ApprovalSetting, type ApprovalStatus } from "./approval.ts";
import type { Agent } from "./agent.ts";
import type { Project } from "./project.ts";
import type { Task, TaskStepView } from "./task.ts";

const FRESH = 20_000; // the result the PM must judge now, or that a step was given
const OLD = 1_500; // results the PM already judged
const MAX_PROMPT = 100_000;

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max)}\n[...dipotong, aslinya ${s.length} karakter]`);

const kinds = (p: Project, setting: ApprovalSetting) => ACTION_KINDS.filter((k) => p.approvals[k] === setting).map((k) => ACTION_LABEL[k]).join("; ");

function projectPart(p: Project, { folders, readFolders }: Task): string {
  const parts = [`# Project: ${p.name}`, `Tujuan: ${p.goal}`];
  if (folders.length) parts.push(`Folder kerja: ${folders.join(", ")}`);
  if (readFolders.length) parts.push(`Folder yang cuma boleh dibaca: ${readFolders.join(", ")}`);
  if (kinds(p, "ask")) parts.push(`Otomatis ditahan sampai user setuju: ${kinds(p, "ask")}. User ditanya sendiri pas aksinya dicoba, jadi langsung kerjain, jangan minta izin duluan`);
  if (kinds(p, "deny")) parts.push(`Dilarang di project ini: ${kinds(p, "deny")}`);
  if (p.rules.trim()) parts.push(`## Aturan project\n${p.rules.trim()}`);
  return parts.join("\n\n");
}

const taskPart = (t: Task) => `# Tugas: ${t.title}${t.description ? `\n\n${t.description}` : ""}`;

const outcome = (s: TaskStepView) =>
  s.status === "done" ? (s.run?.output ?? "") || "(selesai tanpa jawaban)" : `GAGAL: ${s.run?.error ?? "gak ada keterangan"}${s.run?.output ? `\n\nSempat nulis:\n${s.run.output}` : ""}`;

function history(steps: TaskStepView[]): string {
  const last = steps.findLast((s) => s.kind === "work")?.seq;
  const lines: string[] = [];
  for (const s of steps) {
    if (s.userInput) lines.push(`## Pesan dari user\n${s.userInput}`);
    if (s.kind === "work" && s.status !== "running") {
      lines.push(`## Langkah ${s.seq}: ${s.title} (${s.agentId}, ${s.status === "done" ? "selesai" : "gagal"})\n${clip(outcome(s), s.seq === last ? FRESH : OLD)}`);
    }
  }
  return lines.length ? `# Yang udah terjadi\n\n${lines.join("\n\n")}` : "# Yang udah terjadi\n\nBelum ada langkah.";
}

const ANSWER: Record<ApprovalStatus, string> = {
  pending: "masih ditahan, user belum jawab",
  approved: "DISETUJUI dan belum dijalanin. Kasih langkah buat ngejalanin persis aksi itu. Isinya otomatis dikirim ke agent-nya",
  rejected: "DITOLAK. Jangan dicoba lagi kecuali user minta",
  used: "udah dijalanin",
  cancelled: "gak berlaku lagi",
};

/** Newest first from the repository, shown oldest first. */
function approvalPart(approvals: Approval[]): string {
  if (!approvals.length) return "";
  const line = (a: Approval) => `- ${a.title} (${ACTION_LABEL[a.kind]}): ${ANSWER[a.status]}${a.reason ? `. Kata user: ${a.reason}` : ""}`;
  return `# Persetujuan\n\n${approvals.toReversed().map(line).join("\n")}`;
}

/**
 * One PM turn. Holds everything the PM needs to decide, so a turn works on any runtime and after any restart:
 * nothing depends on what an agent remembers.
 */
export function pmPrompt(args: { project: Project; task: Task; steps: TaskStepView[]; agents: Agent[]; approvals: Approval[]; userInput?: string | null; problem?: string | null }): string {
  const { project, task, steps, agents, approvals, userInput, problem } = args;
  const team = agents.map((a) => `- ${a.id}: ${a.name}, ${a.role}`).join("\n");
  const tail = [
    ...(approvals.length ? [approvalPart(approvals)] : []),
    ...(userInput ? [`# Pesan terbaru dari user\n\n${userInput}`] : []),
    ...(problem ? [`# Jawaban lu sebelumnya gak kebaca\n\n${problem}. Ulangi keputusannya dengan format yang bener.`] : []),
    `# Giliran lu sebagai PM

Cek hasil langkah terakhir, lalu tentuin SATU hal berikutnya. Jangan kerjain sendiri, dan jangan bikin beberapa langkah sekaligus.
Agent yang bisa dikasih kerjaan:
${team}

Agent cuma tau isi \`instructions\` dan hasil langkah yang lu sebut di \`uses\`. Dia gak lihat obrolan ini, jadi tulis lengkap.
File besar tetap di folder kerja: minta agent nyebut lokasinya, jangan nyalin isinya.${task.readFolders.length ? "\nKalau folder yang cuma boleh dibaca ternyata harus diubah, bilang ke user lewat `ask`: perlu tugas baru yang boleh ngubah folder itu." : ""}

Tutup jawaban lu dengan tepat satu blok ini, pilih salah satu:

\`\`\`dalang
{"action":"step","agentId":"<id agent>","title":"<judul singkat>","instructions":"<apa yang dikerjain dan kapan dianggap beres>","uses":[<nomor langkah yang hasilnya dibutuhin>]}
\`\`\`
\`{"action":"ask","question":"..."}\` kalau cuma user yang bisa jawab.
\`{"action":"done","summary":"..."}\` kalau tugasnya beres dan hasilnya udah dicek.
\`{"action":"fail","reason":"..."}\` kalau gak mungkin dikerjain.`,
  ].join("\n\n");
  const head = [projectPart(project, task), taskPart(task)].join("\n\n");
  // The ending carries the format, so when it all gets too long the middle gives way.
  const room = Math.max(0, MAX_PROMPT - head.length - tail.length - 100);
  const past = history(steps);
  return [head, past.length <= room ? past : `# Yang udah terjadi\n\n[...bagian awal dipotong]\n${past.slice(-room)}`, tail].join("\n\n");
}

/** One step of work for an agent: the project, its instructions, and the results it was given. */
export function workPrompt(args: { project: Project; task: Task; title: string; instructions: string; given: TaskStepView[]; approved: Approval[] }): string {
  const { project, task, title, instructions, given, approved } = args;
  const each = given.length ? Math.min(FRESH, Math.floor(40_000 / given.length)) : 0;
  return [
    projectPart(project, task),
    `# Langkah lu: ${title}\n\nBagian dari tugas "${task.title}".\n\n${instructions}`,
    ...(given.length ? [`# Hasil langkah sebelumnya\n\n${given.map((s) => `## Langkah ${s.seq}: ${s.title}\n${clip(outcome(s), each)}`).join("\n\n")}`] : []),
    ...(approved.length
      ? [`# Aksi yang udah disetujui\n\nMasing-masing boleh dijalanin sekali dan harus persis sama. Beda sedikit aja bakal ditahan lagi.\n\n${approved.map((a) => `## ${a.title}\n${clip(a.content, Math.min(FRESH, Math.floor(40_000 / approved.length)))}`).join("\n\n")}`]
      : []),
    "# Penutup\n\nJawaban lu diterusin ke PM dan mungkin ke agent lain. Tulis apa yang jadi, di file mana, cara ngeceknya, dan apa yang belum beres. Kalau gagal atau gak yakin, bilang terus terang.",
  ].join("\n\n");
}
