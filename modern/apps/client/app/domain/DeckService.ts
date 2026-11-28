import { DeckRepository } from "./repositories/DeckRepository";

/** 固定デッキのテンプレート slug。デッキ選択 UI は廃止し、全員この 1 種類で対戦する。 */
export const STARTER_DECK_SLUG = "normal";

export class DeckService {
  constructor(private readonly decks: DeckRepository) {}

  /**
   * プレイヤーにアクティブなデッキがあることを保証する。
   * 「既にアクティブ / 既存をアクティブ化 / テンプレートから作成」を DB 側の 1 ステートメントで賄う。
   */
  async ensureStarterDeck(playerId: string) {
    const activeDeck = await this.decks.ensureActivePlayerDeck(playerId, STARTER_DECK_SLUG);
    if (activeDeck) return activeDeck;

    // ここから下は失敗経路のみ（通常は 1 往復で返る）。原因を切り分けて返す。
    const template = await this.decks.getDeckTemplateBySlug(STARTER_DECK_SLUG);
    if (!template) {
      throw new Response("Deck template not found: normal", { status: 500 });
    }
    throw new Response("Failed to create starter deck", { status: 500 });
  }

  async requireActiveDeck(playerId: string) {
    const activeDeck = await this.ensureStarterDeck(playerId);
    if (!activeDeck) {
      throw new Response("Active deck not found", { status: 500 });
    }
    return activeDeck;
  }

  async activateDeck(playerId: string, playerDeckId: string) {
    const ownedDeck = await this.decks.getPlayerDeckForPlayer(playerId, playerDeckId);
    if (!ownedDeck) {
      throw new Response("Deck not found", { status: 404 });
    }

    await this.decks.transaction(async (tx) => {
      const repo = new DeckRepository(tx);
      await repo.deactivatePlayerDecks(playerId);
      await repo.setPlayerDeckActive(playerDeckId, true);
    });
  }
}
