import type { TicketInput } from "./agent.ts";

export interface RulesFacts {
  version: string | null;
  configuration: Record<string, unknown>;
  observations: Record<string, unknown>;
}

function findMatch(text: string, re: RegExp): { quote: string; index: number; groups: string[] } | null {
  const m = re.exec(text);
  if (!m || m.index === undefined) return null;
  return { quote: m[0], index: m.index, groups: m.slice(1) };
}

function precedingWindow(text: string, index: number, width = 28): string {
  return text.slice(Math.max(0, index - width), index).toLowerCase();
}

function isNegatedAt(text: string, index: number): boolean {
  const prev = precedingWindow(text, index);
  return /(?:\b(?:not|no|never|without|neither|nor)\b|n't|không|không\s+phải|sin|sans|pas)\s+(?:[\w'-]+\s+){0,3}$/i.test(prev)
    || /\b(?:is|are|was|were)\s+not\s+$/i.test(prev);
}

function findUnnegated(text: string, re: RegExp): { quote: string; index: number } | null {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  let m: RegExpExecArray | null;
  while ((m = global.exec(text))) {
    if (m.index === undefined) continue;
    if (!isNegatedAt(text, m.index)) return { quote: m[0], index: m.index };
  }
  return null;
}

function findNegated(text: string, re: RegExp): { quote: string; index: number } | null {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  let m: RegExpExecArray | null;
  while ((m = global.exec(text))) {
    if (m.index === undefined) continue;
    if (isNegatedAt(text, m.index)) return { quote: m[0], index: m.index };
  }
  return null;
}


function clauseBefore(text: string, index: number): string {
  const prev = text.slice(Math.max(0, index - 64), index);
  const cut = Math.max(prev.lastIndexOf("."), prev.lastIndexOf(";"), prev.lastIndexOf("!"), prev.lastIndexOf("?"), prev.lastIndexOf(","));
  return (cut >= 0 ? prev.slice(cut + 1) : prev).toLowerCase();
}

function clauseAfter(text: string, end: number): string {
  const next = text.slice(end, end + 48);
  const cut = next.search(/[.;!?]/);
  return (cut >= 0 ? next.slice(0, cut) : next).toLowerCase();
}

function negatedAround(text: string, index: number, length: number): boolean {
  const before = clauseBefore(text, index);
  const after = clauseAfter(text, index + length);
  const beforeNeg = /(?:\b(?:not|no|never|without|neither|nor)\b|n't|không(?:\s+dùng)?|chưa\s+bao\s+giờ)\s+(?:[\w'-]+\s+){0,4}$/i.test(before);
  const afterNeg = /^\s*(?:is|are|was|were|has|have|had)?\s*(?:not|never)\b/.test(after)
    || /^\s*(?:disabled|off)\b/.test(after);
  const inside = /\b(?:not|never)\b/i.test(text.slice(index, index + length));
  return beforeNeg || afterNeg || inside;
}

function classifyMentions(text: string, re: RegExp): { positive: boolean; negative: boolean } {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  let positive = false;
  let negative = false;
  let m: RegExpExecArray | null;
  while ((m = global.exec(text))) {
    if (m.index === undefined) continue;
    if (negatedAround(text, m.index, m[0].length)) negative = true;
    else positive = true;
  }
  return { positive, negative };
}

/** Regex baseline extractor: version, hosting/config, observations, with negation. */
export function extractRulesFacts(ticket: TicketInput): RulesFacts {
  const text = ticket.text;
  const configuration: Record<string, unknown> = {};
  const observations: Record<string, unknown> = {};

  const upgrade = findMatch(text, /(?:upgraded|updated|moved|migrated)?\s*(?:from|từ)\s+(\d+\.\d+(?:\.\d+)?)\s+(?:to|lên|sang)\s+(\d+\.\d+(?:\.\d+)?)/iu);
  const verMatch =
    findMatch(text, /(?:version|ver\.?|v|phiên\s*bản|bản|versión|release|build)\s*[:#]?\s*(\d+\.\d+(?:\.\d+)?)/iu)
    ?? findMatch(text, /(?<![\d.])(\d+\.\d+\.\d+)(?![\d.])/u);
  const version = upgrade?.groups[1] ?? verMatch?.groups[0] ?? null;

  const selfHostedRe = /\b(self[- ]?hosted|on[- ]?prem(?:ise|ises)?|private\s+server)\b|tự\s*host|máy\s*chủ\s*riêng/iu;
  const cloudHostedRe = /\b(cloud(?:[- ]hosted)?|saas)\b|đám\s*mây|en\s+la\s+nube|\bnube\b/iu;
  const selfHosted = findUnnegated(text, selfHostedRe);
  const selfHostedNeg = findNegated(text, selfHostedRe);
  const cloudHosted = findUnnegated(text, cloudHostedRe);
  const cloudHostedNeg = findNegated(text, cloudHostedRe);
  if (selfHosted && cloudHosted) {
    // both asserted: leave hosting unknown
  } else if (selfHosted && !cloudHosted) configuration.hosting = "self-hosted";
  else if (cloudHosted && !selfHosted) configuration.hosting = "cloud";
  else if (selfHostedNeg && cloudHosted) configuration.hosting = "cloud";
  else if (cloudHostedNeg && selfHosted) configuration.hosting = "self-hosted";

  const ssoPhrase = /\b(?:saml\s*sso|single\s+sign[- ]on|sso)\b/iu;
  const ssoStates = classifyMentions(text, ssoPhrase);
  const ssoDisabledPhrase = findMatch(text, /\b(without\s+sso|sso\s+disabled|no\s+sso|local\s+login)\b/iu);
  if (ssoStates.positive && (ssoStates.negative || ssoDisabledPhrase)) {
    // conflict: leave sso unknown
  } else if (ssoStates.negative || ssoDisabledPhrase) configuration.sso = false;
  else if (ssoStates.positive) configuration.sso = true;

  const diffEventIds = findMatch(text, /(?:event\s*ids?\s+(?:are\s+)?(?:all\s+)?(?:different|distinct|unique|not\s+the\s+same)|different\s+event\s*ids?|distinct\s+event\s*ids?)/iu);
  const sameEventIdsRe = /(?:same\s+event\s*id|identical\s+event\s*ids?|duplicate\s+event\s*ids?|event\s*ids?\s+(?:are\s+)?(?:identical|the\s+same|duplicated))/iu;
  const sameEventIds = findUnnegated(text, sameEventIdsRe);
  const sameEventIdsNeg = findNegated(text, sameEventIdsRe);
  const noDuplicate = findMatch(text, /\b(?:no|without|zero)\s+duplicate\s+event\s*ids?\b/iu);
  if (diffEventIds && sameEventIds) {
    // ambiguous
  } else if (diffEventIds || noDuplicate || sameEventIdsNeg) observations.duplicate_event_ids = false;
  else if (sameEventIds) observations.duplicate_event_ids = true;

  const cachePhrase = /(?:cache\s+(?:is\s+|was\s+)?(?:already\s+)?(?:not\s+|never\s+)?cleared|(?:not\s+|never\s+)?cleared\s+(?:the\s+)?(?:browser\s+)?cache|(?:đã\s+)?xóa\s+(?:bộ\s+nhớ\s+)?cache)/iu;
  const cacheStates = classifyMentions(text, cachePhrase);
  if (cacheStates.positive && cacheStates.negative) {
    // conflict: leave cache_cleared unknown
  } else if (cacheStates.negative) observations.cache_cleared = false;
  else if (cacheStates.positive) observations.cache_cleared = true;

  return { version, configuration, observations };
}
