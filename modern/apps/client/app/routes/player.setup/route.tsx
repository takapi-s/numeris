import { db } from "@packages/db/client.server";
import { Form, data, redirect } from "react-router";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { PageShell } from "../../components/ui/PageShell";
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
      <header className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-table-ink-muted">Player</p>
          <h1 className="text-lg font-semibold tracking-tight sm:text-xl">プレイヤー設定</h1>
        </div>
      </header>

      <div className="mt-6 grid place-items-center">
        <Card className="w-full max-w-md">
          <CardHeader>
            <h2 className="text-sm font-semibold text-table-ink">表示名</h2>
            <p className="mt-1 text-sm text-table-ink-muted">ルーム作成・参加に使用します。</p>
          </CardHeader>
          <CardContent className="space-y-3">
            {reset ? (
              <output className="block rounded-btn bg-table-pill p-4 text-sm text-table-ink-muted ring-1 border-table-border">
                前回のセッションが無効でした。もう一度名前を登録してください。
              </output>
            ) : null}

            {error ? (
              <div className="rounded-btn bg-table-pill p-4 text-sm text-table-ink ring-1 border-table-border">
                {error}
              </div>
            ) : null}

            <Form method="post" className="space-y-3">
              <Input
                name="displayName"
                placeholder="例: takapi"
                maxLength={32}
                required
                autoFocus
              />
              <Button variant="primary" className="w-full" type="submit">
                はじめる
              </Button>
            </Form>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
