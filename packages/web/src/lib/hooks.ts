import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { type Info, type Stats, api } from "./api.ts";

export function useHash() {
  const [h, setH] = useState(() => window.location.hash.slice(1) || "/");
  useEffect(() => {
    const f = () => {
      setH(window.location.hash.slice(1) || "/");
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  return h;
}
export const go = (path: string) => {
  window.location.hash = path;
};

let infoP: Promise<Info> | null = null;
export const loadInfo = () => {
  infoP ??= api.info().catch((e) => {
    infoP = null;
    throw e;
  });
  return infoP;
};
export function useInfo() {
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    loadInfo().then((i) => on && setInfo(i), (e: Error) => on && setErr(e.message));
    return () => {
      on = false;
    };
  }, []);
  return { info, err };
}

const statsSubs = new Set<() => void>();
/** Ask every mounted useStats to refetch (after a claim, a purchase or a battle). */
export const refreshStats = () => statsSubs.forEach((f) => f());

export function useStats(addr: Hex) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const f = () => setN((k) => k + 1);
    statsSubs.add(f);
    return () => void statsSubs.delete(f);
  }, []);
  useEffect(() => {
    let on = true;
    api.stats(addr).then((s) => on && (setStats(s), setErr(null)), (e: Error) => on && setErr(e.message));
    return () => {
      on = false;
    };
  }, [addr, n]);
  return { stats, err };
}
