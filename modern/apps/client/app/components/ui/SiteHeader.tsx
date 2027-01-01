import type React from "react";
import { Link, href } from "react-router";
import { BgmToggle } from "../audio/BgmToggle";

export function SiteHeader({
  screen,
  roomId = null,
  playerName,
  trailing,
}: {
  screen: "lobby" | "room";
  roomId?: number | null;
  playerName?: string | null;
  trailing?: React.ReactNode;
}) {
  return (
    <header className="flex items-end justify-between gap-4 border-b border-table-border pb-4">
      <Link to={href("/")} className="min-w-0">
        <p className="font-display text-[30px] leading-none text-table-ink">Numeris</p>
        <p className="mt-1 text-[12px] text-table-ink-muted">友だちと、ひと勝負。</p>
      </Link>
      <div className="flex items-center gap-4">
        {trailing}
        <BgmToggle screen={screen} roomId={roomId} />
        {playerName ? (
          <p className="max-w-[10rem] truncate text-[13px] text-table-ink">{playerName}</p>
        ) : (
          <Link
            to={href("/player/setup")}
            className="text-[13px] text-table-ink underline decoration-table-border underline-offset-4 hover:decoration-table-ink"
          >
            名前を書く
          </Link>
        )}
      </div>
    </header>
  );
}
