import { describe, expect, test } from "bun:test";
import { prioritizeMembers, priorityReason, validContactTime, type PrioritizableMember } from "./priority";

const asOf = new Date("2026-12-11T23:59:59Z");

const m = (memberKey: string, over: Partial<PrioritizableMember> = {}): PrioritizableMember => ({
  memberKey,
  riskLevel: "High",
  openGaps: ["CBP"],
  lastContactAt: new Date("2026-10-01T00:00:00Z"),
  ...over,
});

const order = (members: PrioritizableMember[]) => prioritizeMembers(members, asOf).map((x) => x.memberKey);

describe("prioritizeMembers", () => {
  test("orders by risk: Very High, High, Moderate, Low", () => {
    const list = [
      m("low", { riskLevel: "Low" }),
      m("high", { riskLevel: "High" }),
      m("vhigh", { riskLevel: "Very_High" }),
      m("mod", { riskLevel: "Moderate" }),
    ];
    expect(order(list)).toEqual(["vhigh", "high", "mod", "low"]);
  });

  test("risk outranks gap count", () => {
    const list = [m("lowMany", { riskLevel: "Low", openGaps: ["A", "B", "C"] }), m("highOne", { riskLevel: "High" })];
    expect(order(list)).toEqual(["highOne", "lowMany"]);
  });

  test("more open gaps first within the same risk", () => {
    const list = [m("one", { openGaps: ["A"] }), m("three", { openGaps: ["A", "B", "C"] }), m("two", { openGaps: ["A", "B"] })];
    expect(order(list)).toEqual(["three", "two", "one"]);
  });

  test("never-contacted members come before contacted ones", () => {
    const list = [m("contacted"), m("never", { lastContactAt: null })];
    expect(order(list)).toEqual(["never", "contacted"]);
  });

  test("oldest contact first", () => {
    const list = [
      m("recent", { lastContactAt: new Date("2026-12-01T00:00:00Z") }),
      m("old", { lastContactAt: new Date("2026-08-01T00:00:00Z") }),
      m("mid", { lastContactAt: new Date("2026-10-01T00:00:00Z") }),
    ];
    expect(order(list)).toEqual(["old", "mid", "recent"]);
  });

  test("a contact time after asOf is invalid and ranks as never contacted", () => {
    const list = [m("valid"), m("future", { lastContactAt: new Date("2026-12-20T00:00:00Z") })];
    expect(order(list)).toEqual(["future", "valid"]);
  });

  test("missing risk level sorts last", () => {
    const list = [m("none", { riskLevel: null, openGaps: ["A", "B", "C"] }), m("low", { riskLevel: "Low" })];
    expect(order(list)).toEqual(["low", "none"]);
  });

  test("memberKey breaks full ties so paging is stable", () => {
    const list = [m("b"), m("c"), m("a")];
    expect(order(list)).toEqual(["a", "b", "c"]);
  });

  test("does not change the input array", () => {
    const list = [m("b", { riskLevel: "Low" }), m("a", { riskLevel: "Very_High" })];
    prioritizeMembers(list, asOf);
    expect(list.map((x) => x.memberKey)).toEqual(["b", "a"]);
  });

  test("empty list", () => {
    expect(prioritizeMembers([], asOf)).toEqual([]);
  });
});

describe("validContactTime", () => {
  test("null stays null", () => {
    expect(validContactTime(null, asOf)).toBeNull();
  });
  test("a time after asOf is invalid", () => {
    expect(validContactTime(new Date("2026-12-12T00:00:00Z"), asOf)).toBeNull();
  });
  test("a time before asOf is kept", () => {
    const d = new Date("2026-11-01T00:00:00Z");
    expect(validContactTime(d, asOf)).toBe(d.getTime());
  });
});

describe("priorityReason", () => {
  test("states risk and gap count", () => {
    expect(priorityReason(m("x", { riskLevel: "Very_High", openGaps: ["A", "B", "C"] }), asOf)).toBe(
      "Very high risk with 3 open care gaps",
    );
  });
  test("uses the singular for one gap", () => {
    expect(priorityReason(m("x", { riskLevel: "Low" }), asOf)).toBe("Low risk with 1 open care gap");
  });
  test("adds never contacted", () => {
    expect(priorityReason(m("x", { lastContactAt: null }), asOf)).toBe("High risk with 1 open care gap, never contacted");
  });
  test("unknown risk", () => {
    expect(priorityReason(m("x", { riskLevel: null }), asOf)).toBe("Unknown risk with 1 open care gap");
  });
});
