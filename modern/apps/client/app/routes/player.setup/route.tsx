import { Form, redirect } from "react-router";
import { db } from "@packages/db/client.server";
import { DeckService } from "../../domain/DeckService";
import { PlayerRepository } from "../../domain/repositories/PlayerRepository";
import { DeckRepository } from "../../domain/repositories/DeckRepository";
import { commitSession, getSession } from "../../lib/session.server";
import type { Route } from "./+types/route";
import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { PageShell } from "../../components/ui/PageShell";

export const meta: Route.MetaFunction = () => [{ title: "Player Setup" }];

export async function loader(args: Route.LoaderArgs) {
  const session = await getSession(args.request, args.context.cloudflare.env);
  if (session.get("playerId") && session.get("displayName")) {
    throw redirect("/");
  }
  return {};
}

export async function action(args: Route.ActionArgs) {
  const existingSession = await getSession(args.request, args.context.cloudflare.env);
  if (existingSession.get("playerId") && existingSession.get("displayName")) {
    throw redirect("/");
  }

  const formData = await args.request.formData();
  const displayName = String(formData.get("displayName") ?? "").trim();
  if (!displayName) {
    return { error: "名前を入力してください" };
  }

  const dbClient = db({ DATABASE_URL: args.context.cloudflare.env.HYPERDRIVE.connectionString });
  // プレイヤー作成とスターターデッキ作成は不可分。デッキ作成が失敗したら
  // プレイヤーを残さない（以前は孤児プレイヤーが増えていた）。
  const created = await new DeckRepository(dbClient).transaction(async (tx) => {
    const player = await new PlayerRepository(tx).createPlayer(displayName);
    if (!player) throw new Response("Failed to create player", { status: 500 });
    await new DeckService(new DeckRepository(tx)).ensureStarterDeck(player.id);
    return player;
  });

  const session = await getSession(args.request, args.context.cloudflare.env);
  session.set("playerId", created.id);
  session.set("displayName", created.displayName);

  throw redirect("/", {
    headers: { "Set-Cookie": await commitSession(session, args.context.cloudflare.env) },
  });
}

export default function PlayerSetupRoute({ actionData }: Route.ComponentProps) {
  const error = actionData && "error" in actionData ? (actionData as any).error : undefined;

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
            {error ? (
              <div className="rounded-btn bg-table-pill p-4 text-sm text-table-ink ring-1 border-table-border">
                {error}
              </div>
            ) : null}

            <Form method="post" className="space-y-3">
              <Input name="displayName" placeholder="例: takapi" maxLength={32} required autoFocus />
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

