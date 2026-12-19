// Clarify (ADR 0001): the pure pieces. intake.md starts with CLARIFY and holds up to 5 questions; the engine keeps the
// count, records the answers, writes clarifications.md and builds the agreements comment. job.js wires them to the job.
//
// The questions, as intake writes them:
//
//   CLARIFY
//
//   ## Questions
//
//   ### 1. <the question>
//   - Options:
//     1. <option, and what changes if it is chosen>
//     2. <option>
//   - Recommended: <option number>
//   - Why it matters: <what the answer changes>
//
// Numbered from 1 with no gaps, at most 5 questions, 2 to 5 options each. Everything is data from an agent that read an
// untrusted issue: it is reduced to one line before it is shown, stored or posted.
import { sectionLines } from './section.js';

export const MAX_QUESTIONS = 5;
export const MAX_CYCLES = 2;
const MAX_OPTIONS = 5;

/** The first line of intake.md says CLARIFY (the token ensure-output accepts). */
export const startsWithClarify = (text) => /^CLARIFY( |$)/.test(String(text ?? '').replace(/^﻿/, '').split(/\r?\n/, 1)[0]);

/** One line of plain text: control characters and line breaks become spaces, HTML comment marks are broken (so no factory marker can be forged), long text is cut. */
export function oneLine(text, max = 300) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/<!--/g, '<! --').replace(/-->/g, '-- >')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * The questions of a CLARIFY intake.md.
 * @returns {{ n: number, text: string, options: string[], recommended: number, why: string }[]}
 * @throws {Error} naming what is wrong
 */
export function parseQuestions(text) {
  const section = sectionLines(text, 'Questions', { exact: true });
  const blocks = [];
  for (const { text: line } of section ?? []) {
    const head = /^###\s+(\d+)[.)]\s+(.*\S)\s*$/.exec(line);
    if (head) blocks.push({ n: Number(head[1]), text: head[2], lines: [] });
    else if (blocks.length) blocks.at(-1).lines.push(line);
  }
  if (!blocks.length) throw new Error('no questions: intake.md needs a `## Questions` section with `### 1. <question>`');
  if (blocks.length > MAX_QUESTIONS) throw new Error(`at most ${MAX_QUESTIONS} questions, got ${blocks.length}`);
  return blocks.map((b, i) => {
    if (b.n !== i + 1) throw new Error(`questions must be numbered 1, 2, 3... in order (found ${b.n} where ${i + 1} was expected)`);
    const where = `question ${b.n}`;
    const options = [];
    let recommended = null;
    let why = null;
    let inOptions = false;
    for (const line of b.lines) {
      const option = /^\s*(\d+)[.)]\s+(.*\S)\s*$/.exec(line);
      const recommend = /^\s*[-*]\s*Recommended:\s*(\d+)\b/i.exec(line);
      const reason = /^\s*[-*]\s*Why it matters:\s*(.*)$/i.exec(line);
      if (/^\s*[-*]\s*Options:\s*$/i.test(line)) { inOptions = true; continue; }
      if (recommend) { recommended = Number(recommend[1]); inOptions = false; continue; }
      if (reason) { why = reason[1]; inOptions = false; continue; }
      if (inOptions && option) {
        if (Number(option[1]) !== options.length + 1) throw new Error(`${where}: options must be numbered 1, 2, 3... in order (found ${option[1]})`);
        options.push(oneLine(option[2], 200));
      } else if (why !== null && line.trim() && !/^\s*[-*]\s/.test(line)) why += ` ${line}`;
    }
    if (options.length < 2) throw new Error(`${where}: at least 2 options are needed under \`- Options:\`, got ${options.length}`);
    if (options.length > MAX_OPTIONS) throw new Error(`${where}: at most ${MAX_OPTIONS} options, got ${options.length}`);
    if (!Number.isInteger(recommended) || recommended < 1 || recommended > options.length) {
      throw new Error(`${where}: \`- Recommended:\` must be an option number from 1 to ${options.length}, got ${recommended ?? 'nothing'}`);
    }
    if (!oneLine(why)) throw new Error(`${where}: missing \`- Why it matters:\``);
    return { n: b.n, text: oneLine(b.text), options, recommended, why: oneLine(why, 400) };
  });
}

/** What `clarify next` prints for a question. */
export function questionText(q, of) {
  return [
    `Question ${q.n} of ${of}`, q.text, '',
    ...q.options.map((o, i) => `${i + 1}. ${o}${i + 1 === q.recommended ? ' (recommended)' : ''}`), '',
    `Recommended: ${q.recommended}`, `Why it matters: ${q.why}`,
  ].join('\n');
}

/** The `- Q: … → A: …` lines of one cycle: every question, answered or not. */
export function sessionLines(questions, answers) {
  return questions.map((q) => {
    const a = answers.find((x) => x.n === q.n);
    return `- Q: ${q.text} → A: ${a ? `${a.text} (@${a.by})` : 'not answered (the person stopped)'}`;
  });
}

/** clarifications.md with this cycle's session added: one `## Clarifications`, one `### Session <date>` per cycle. */
export function withSession(existing, date, lines) {
  const session = `### Session ${date}\n${lines.join('\n')}\n`;
  return existing && existing.trim() ? `${existing.replace(/\n*$/, '\n')}\n${session}` : `## Clarifications\n\n${session}`;
}

const fenceOf = (text) => '`'.repeat(Math.max(3, ...(String(text).match(/`+/g) ?? []).map((r) => r.length + 1)));

const TEXT = {
  en: {
    title: (id) => `**Factory clarifications** for job \`${id}\`: what was agreed before the spec.`,
    note: 'Intake and the spec writer follow these agreements, and the approver treats anything that contradicts them as a deviation. The factory reads no comment written here after the build starts: write it on the pull request.',
  },
  es: {
    title: (id) => `**Acuerdos de la factory** para el job \`${id}\`: lo que se acordó antes del spec.`,
    note: 'Intake y quien escribe el spec respetan estos acuerdos, y el aprobador toma como desvío lo que los contradiga. La factory no lee los comentarios que se escriban acá una vez que empieza el build: escribilos en el pull request.',
  },
  pt: {
    title: (id) => `**Acordos da factory** para o job \`${id}\`: o que foi combinado antes do spec.`,
    note: 'O intake e quem escreve o spec respeitam estes acordos, e o aprovador trata como desvio o que os contradiga. A factory não lê comentários escritos aqui depois que o build começa: escreva-os no pull request.',
  },
};

/** The agreements comment, in a language. The marker `<!-- factory:clarify <id> -->` is its first line. */
export const clarifyBody = (lang) => ({ id, list = [] }) => {
  const body = list.join('\n');
  const fence = fenceOf(body);
  return `<!-- factory:clarify ${id} -->\n${TEXT[lang].title(id)}\n\n${fence}\n${body}\n${fence}\n\n${TEXT[lang].note}\n`;
};
