import { expect, test } from "bun:test";
import { readIdeas, readNext } from "../src/ideas.ts";

test("questions come out plain, however they're written", () => {
  expect(readIdeas('1. "Why does my EBF not run?"\n- **What do I need for the next quest?**\n\nWhere are my circuits?\n')).toEqual(["Why does my EBF not run?", "What do I need for the next quest?", "Where are my circuits?"]);
});

test("what isn't a short question is left out, and there are never more than four", () => {
  const long = "How do I make a very long production line with every machine that I have in my base?";
  expect(readIdeas(`Here are the questions:\n${long}\nSort my chests\nSort my chests\nok\nWhat's next?\nThird one?\nFourth one?\nFifth one?`)).toEqual(["Sort my chests", "What's next?", "Third one?", "Fourth one?"]);
  expect(readIdeas("")).toEqual([]);
});

test("a guess at the next message is one short line, or nothing", () => {
  expect(readNext('"Yes, load those 7 chunks"\n')).toBe("Yes, load those 7 chunks");
  expect(["-", "", "- ", `How ${"very ".repeat(20)}long?`].map(readNext)).toEqual([undefined, undefined, undefined, undefined]);
});
