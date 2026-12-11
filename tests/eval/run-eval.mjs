#!/usr/bin/env node
/**
 * BlueBot 评测集离线校验器（M0）
 *
 * 用法：
 *   node tests/eval/run-eval.mjs --validate    # 校验 questions.yaml 结构并输出统计
 *
 * 说明：零第三方依赖，自带受限 YAML 子集解析（仅支持本文件用到的写法）。
 * 此脚本只做“结构完整性”校验，不代表真实模型效果；P50/P95 需连真实会话运行。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = path.join(HERE, "questions.yaml");
const REQUIRED_CATEGORIES = {
  "simple-qa": 10,
  "project-ledger": 5,
  "file-feedback": 5,
};
const TOTAL_EXPECTED = 20;
const REQUIRED_FIELDS = ["id", "category", "prompt", "expect", "tools", "max_seconds"];

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#" && i > 0 && /\s/.test(line[i - 1])) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function unquote(value) {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

/** 解析 questions.yaml 的受限子集，返回 { categories, questions } */
function parseYaml(text) {
  const lines = text.split(/\r?\n/);
  const result = { version: null, categories: [], questions: [] };
  let section = null;
  let item = null;
  let blockKey = null;
  let blockLines = [];
  let blockIndent = 0;

  const flushBlock = () => {
    if (item && blockKey) {
      const body = blockLines.join("\n").replace(/\s+$/g, "");
      item[blockKey] = body;
    }
    blockKey = null;
    blockLines = [];
  };

  for (const rawLine of lines) {
    if (blockKey !== null) {
      const indent = rawLine.length - rawLine.trimStart().length;
      if (rawLine.trim() === "" || indent > blockIndent) {
        blockLines.push(rawLine.slice(Math.min(rawLine.length, blockIndent + 2)));
        continue;
      }
      flushBlock();
    }
    const line = stripComment(rawLine);
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const t = line.trim();

    if (indent === 0) {
      if (t === "categories:") { section = "categories"; item = null; continue; }
      if (t === "questions:") { section = "questions"; item = null; continue; }
      if (t.startsWith("version:")) { result.version = Number(unquote(t.slice("version:".length))); section = null; continue; }
      continue;
    }

    if (t.startsWith("- ")) {
      item = {};
      section === "categories" ? result.categories.push(item) : result.questions.push(item);
      const rest = t.slice(2).trim();
      const ci = rest.indexOf(":");
      if (ci > 0) item[rest.slice(0, ci).trim()] = unquote(rest.slice(ci + 1));
      continue;
    }

    const ci = t.indexOf(":");
    if (ci <= 0 || !item) continue;
    const key = t.slice(0, ci).trim();
    const value = t.slice(ci + 1).trim();

    if (value === "|") {
      blockKey = key;
      blockLines = [];
      blockIndent = indent;
      continue;
    }
    if (value === "[]") { item[key] = []; continue; }
    if (value.startsWith("[") && value.endsWith("]")) {
      item[key] = value.slice(1, -1).split(",").map((s) => unquote(s)).filter((s) => s.length > 0);
      continue;
    }
    item[key] = Number.isFinite(Number(unquote(value))) && /^\d+$/.test(unquote(value)) ? Number(unquote(value)) : unquote(value);
  }
  flushBlock();
  return result;
}

function validate(file) {
  const errors = [];
  const warnings = [];
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    return { ok: false, errors: ["无法读取评测集文件: " + String(err && err.message)], warnings, stats: null };
  }

  const doc = parseYaml(text);
  if (doc.version !== 1) errors.push("version 必须为 1，实际: " + doc.version);
  if (!doc.categories.length) errors.push("缺少 categories 段");

  const declared = new Map();
  for (const c of doc.categories) {
    if (!c.id) { errors.push("分类缺少 id: " + JSON.stringify(c)); continue; }
    if (!c.title) errors.push("分类 " + c.id + " 缺少 title");
    if (!Number.isInteger(c.expected_count)) errors.push("分类 " + c.id + " 的 expected_count 不是整数");
    declared.set(c.id, c.expected_count);
  }
  for (const [id, n] of Object.entries(REQUIRED_CATEGORIES)) {
    if (declared.get(id) !== n) errors.push("分类 " + id + " 的 expected_count 应为 " + n + "，实际: " + declared.get(id));
  }

  const questions = doc.questions;
  if (questions.length !== TOTAL_EXPECTED) errors.push("题目总数应为 " + TOTAL_EXPECTED + "，实际: " + questions.length);

  const ids = new Set();
  const counts = {};
  questions.forEach((q, i) => {
    const label = q.id || "第 " + (i + 1) + " 题";
    for (const f of REQUIRED_FIELDS) {
      if (q[f] === undefined || q[f] === "") errors.push(label + " 缺少字段 " + f);
    }
    if (q.id) {
      if (ids.has(q.id)) errors.push("题目 id 重复: " + q.id);
      ids.add(q.id);
    } else {
      errors.push("第 " + (i + 1) + " 题缺少 id");
    }
    if (q.category && !declared.has(q.category)) errors.push(label + " 的 category 未在 categories 中声明: " + q.category);
    if (!Array.isArray(q.tools)) errors.push(label + " 的 tools 必须是数组");
    if (q.max_seconds !== undefined && (!Number.isInteger(q.max_seconds) || q.max_seconds <= 0)) {
      errors.push(label + " 的 max_seconds 必须是正整数");
    }
    if (typeof q.prompt === "string" && q.prompt.trim().length < 5) errors.push(label + " 的 prompt 过短");
    if (typeof q.expect === "string" && q.expect.trim().length < 5) errors.push(label + " 的 expect 过短");
    if (q.category) counts[q.category] = (counts[q.category] || 0) + 1;
  });

  for (const [id, n] of Object.entries(REQUIRED_CATEGORIES)) {
    const actual = counts[id] || 0;
    if (actual !== n) errors.push("分类 " + id + " 实际题目数应为 " + n + "，实际: " + actual);
  }

  const toolUse = questions.filter((q) => Array.isArray(q.tools) && q.tools.length > 0).length;
  const noTool = questions.filter((q) => Array.isArray(q.tools) && q.tools.length === 0).length;

  const stats = {
    file: path.relative(process.cwd(), file).replace(/\\/g, "/"),
    total: questions.length,
    by_category: REQUIRED_CATEGORIES,
    actual_by_category: counts,
    with_tools: toolUse,
    without_tools: noTool,
    unique_ids: ids.size,
    max_seconds_total: questions.reduce((s, q) => s + (Number(q.max_seconds) || 0), 0),
    warnings,
  };
  return { ok: errors.length === 0, errors, warnings, stats };
}

const args = process.argv.slice(2);
const validateIndex = args.indexOf("--validate");
const fileArgIndex = args.indexOf("--file");
const file = fileArgIndex >= 0 ? path.resolve(args[fileArgIndex + 1]) : DEFAULT_FILE;

if (validateIndex < 0) {
  console.error("用法: node tests/eval/run-eval.mjs --validate [--file <questions.yaml>]");
  process.exit(2);
}

const result = validate(file);
const payload = { ok: result.ok, mode: "validate", ...result.stats, errors: result.errors };
console.log(JSON.stringify(payload, null, 2));

if (!result.ok) {
  console.error("\n评测集校验失败，共 " + result.errors.length + " 处问题。");
  process.exit(1);
}
console.error("\n评测集校验通过。");
process.exit(0);
