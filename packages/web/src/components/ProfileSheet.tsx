import { useState } from "react";
import { Btn } from "./kit.tsx";
import { exportKey, importKey, loadProfile, player, saveProfile } from "../lib/burner.ts";
import { addrUrl } from "../lib/config.ts";

export function ProfileSheet({ onClose }: { onClose: () => void }) {
  const me = player();
  const [name, setName] = useState(loadProfile().name);
  const [confirmCopy, setConfirmCopy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [paste, setPaste] = useState("");
  const [err, setErr] = useState<string | null>(null);

  async function copyKey() {
    setErr(null);
    try {
      await navigator.clipboard.writeText(exportKey());
      setCopied("Backup key copied. Keep it somewhere private.");
      try {
        localStorage.setItem("mempire.backedUp.v1", "1");
      } catch {
        /* ignore */
      }
      setConfirmCopy(false);
    } catch {
      setErr("The clipboard is blocked in this browser, so the key wasn't copied.");
    }
  }
  function doImport() {
    setErr(null);
    try {
      importKey(paste);
      setPaste("");
      location.reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="scrim" onClick={onClose} role="dialog" aria-modal aria-label="Your profile">
      <div className="sheet panel" onClick={(e) => e.stopPropagation()}>
        <div className="in cardsheet">
          <button className="round close" onClick={onClose} aria-label="Close">✕</button>
          <b className="display" style={{ fontSize: 24 }}>Your profile</b>
          <label className="namefield" style={{ marginBottom: 0 }}>
            <span className="dim small">Your name</span>
            <input value={name} onChange={(e) => { setName(e.target.value); saveProfile({ name: e.target.value.trim().slice(0, 18) }); }} maxLength={18} placeholder="Emperor" autoComplete="nickname" />
          </label>
          <div className="well profaddr">
            <span className="dim small">Player address</span>
            <a className="mono" href={addrUrl(me.address)} target="_blank" rel="noreferrer">{me.address} ↗</a>
          </div>
          {confirmCopy ? (
            <div className="note">
              Anyone with this key owns your wins and Gems.
              <div className="primer-btns" style={{ marginTop: 10 }}>
                <Btn label="CANCEL" tone="ghost" size="sm" onClick={() => setConfirmCopy(false)} />
                <Btn label="COPY" tone="red" size="sm" onClick={copyKey} />
              </div>
            </div>
          ) : (
            <Btn label="COPY BACKUP KEY" tone="blue" onClick={() => { setCopied(null); setConfirmCopy(true); }} />
          )}
          {copied ? <p className="dim small" role="status" style={{ margin: 0 }}>{copied}</p> : null}
          {importing ? (
            <label className="namefield" style={{ marginBottom: 0 }}>
              <span className="dim small">Paste a backup key (replaces this browser's player)</span>
              <input value={paste} onChange={(e) => setPaste(e.target.value)} type="password" placeholder="0x…" autoComplete="off" spellCheck={false} />
              <Btn label="IMPORT AND RELOAD" disabled={!paste.trim()} onClick={doImport} />
            </label>
          ) : (
            <Btn label="IMPORT KEY" tone="ghost" onClick={() => { setErr(null); setImporting(true); }} />
          )}
          {err ? <p className="err" role="alert" style={{ margin: 0 }}>{err}</p> : null}
        </div>
      </div>
    </div>
  );
}
