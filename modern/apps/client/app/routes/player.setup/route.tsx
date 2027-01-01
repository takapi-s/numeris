import { db } from "@packages/db/client.server";
import { Form, data, redirect } from "react-router";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { PageShell } from "../../components/ui/PageShell";
import { SiteHeader } from "../../components/ui/SiteHeader";
import { DeckService } from "../../domain/DeckService";
import { DeckRepository } from "../../domain/repositories/DeckRepository";
import { PlayerRepository } from "../../domain/repositories/PlayerRepository";
import { commitSession, expiredSessionCookie, getSession } from "../../lib/session.server";
import type { Route } from "./+types/route";

export const meta: Route.MetaFunction = () => [{ title: "Player Setup" }];

export async function loader(args: Route.LoaderArgs) {
  const env = args.context.cloudflare.env;
  const session = await getSession(args.request, env);
  const playerId = session.get("playerId");
  const reset = new URL(args.request.url).searchParams.get("reset") === "1";

  if (playerId) {
    // セッションが指すプレイヤーが実在するときだけ「設定済み」とみなす。
    // 行が消えている場合は Cookie を捨ててフォームを出す（/ へ戻すと抜け出せない）。
    const dbClient = db({ DATABASE_URL: env.HYPERDRIVE.connectionString });
    const player = await new PlayerRepository(dbClient).getPlayerById(playerId);
    if (player) {
      throw redirect("/");
    }
    return data({ reset }, { headers: { "Set-Cookie": await expiredSessionCookie(session, env) } });
  }

  return { reset };
}

export async function action(args: Route.ActionArgs) {
  const env = args.context.cloudflare.env;
  const dbClient = db({ DATABASE_URL: env.HYPERDRIVE.connectionString });
  const playerRepo = new PlayerRepository(dbClient);

  const existingSession = await getSession(args.request, env);
  const existingPlayerId = existingSession.get("playerId");
  if (existingPlayerId && (await playerRepo.getPlayerById(existingPlayerId))) {
    throw redirect("/");
  }

  const formData = await args.request.formData();
  const displayName = String(formData.get("displayName") ?? "").trim();
  if (!displayName) {
    return { error: "名前を入力してください" };
  }

  // プレイヤー作成とスターターデッキ作成は不可分。デッキ作成が失敗したら
  // プレイヤーを残さない（以前は孤児プレイヤーが増えていた）。
  const created = await new DeckRepository(dbClient).transaction(async (tx) => {
    const player = await new PlayerRepository(tx).createPlayer(displayName);
    if (!player) throw new Response("Failed to create player", { status: 500 });
    await new DeckService(new DeckRepository(tx)).ensureStarterDeck(player.id);
    return player;
  });

  const session = await getSession(args.request, env);
  session.set("playerId", created.id);
  session.set("displayName", created.displayName);

  throw redirect("/", {
    headers: { "Set-Cookie": await commitSession(session, env) },
  });
}

export default function PlayerSetupRoute({ loaderData, actionData }: Route.ComponentProps) {
  const error = actionData?.error ?? undefined;
  const reset = loaderData.reset === true;

  return (
    <PageShell>
      <SiteHeader screen="lobby" />

      <div className="mt-10 max-w-md">
        <h1 className="font-display text-[32px] leading-tight text-table-ink">名前を書く</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-table-ink-muted">
          卓に座るときの名前です。あとから席に出ます。
        </p>

        <div className="mt-8 space-y-3">
          {reset ? (
            <output className="block border-l-2 border-table-accent pl-3 text-[14px] text-table-ink">
              前回のセッションが無効でした。もう一度名前を書いてください。
            </output>
          ) : null}

          {error ? (
            <div className="border-l-2 border-table-accent pl-3 text-[14px] text-table-ink">{error}</div>
          ) : null}

          <Form method="post" className="space-y-3">
            <Input
              name="displayName"
              placeholder="たかし"
              maxLength={32}
              required
              autoFocus
              className="rounded-none"
            />
            <Button variant="primary" className="w-full rounded-none" type="submit">
              はじめる
            </Button>
          </Form>
        </div>
      </div>
    </PageShell>
  );
}
