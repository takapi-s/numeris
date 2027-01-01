import {
  abilities,
  cardTemplates,
  deckTemplateAbilities,
  deckTemplateCards,
  deckTemplates,
  playerDeckAbilities,
  playerDeckCards,
  playerDecks,
  rooms,
} from "@packages/db/schemas";
import { and, asc, eq, sql } from "drizzle-orm";
import type { DrizzleDB } from "../types";

/** プレイヤーのデッキ 1 行（テンプレート結合済み）。`getActivePlayerDeck` と同じ形。 */
export type PlayerDeckRow = {
  id: string;
  playerId: string;
  name: string;
  isActive: boolean;
  baseTemplateId: string;
  baseTemplateSlug: string;
  baseTemplateName: string;
};

export class DeckRepository {
  constructor(private readonly db: DrizzleDB) {}

  async transaction<T>(fn: (tx: DrizzleDB) => Promise<T>) {
    return this.db.transaction(async (tx) => fn(tx as unknown as DrizzleDB));
  }

  async listDeckTemplates() {
    return this.db
      .select({
        id: deckTemplates.id,
        slug: deckTemplates.slug,
        name: deckTemplates.name,
        version: deckTemplates.version,
      })
      .from(deckTemplates)
      .orderBy(asc(deckTemplates.createdAt));
  }

  async getDeckTemplateById(id: string) {
    const rows = await this.db
      .select({
        id: deckTemplates.id,
        slug: deckTemplates.slug,
        name: deckTemplates.name,
        version: deckTemplates.version,
      })
      .from(deckTemplates)
      .where(eq(deckTemplates.id, id))
      .limit(1);
    return rows[0] ?? null;
  }

  async getDeckTemplateBySlug(slug: string) {
    const rows = await this.db
      .select({
        id: deckTemplates.id,
        slug: deckTemplates.slug,
        name: deckTemplates.name,
        version: deckTemplates.version,
      })
      .from(deckTemplates)
      .where(eq(deckTemplates.slug, slug))
      .limit(1);
    return rows[0] ?? null;
  }

  async listDeckTemplateCards(deckTemplateId: string) {
    return this.db
      .select({
        cardTemplateId: deckTemplateCards.cardTemplateId,
        count: deckTemplateCards.count,
        color: cardTemplates.color,
        number: cardTemplates.number,
        slug: cardTemplates.slug,
      })
      .from(deckTemplateCards)
      .innerJoin(cardTemplates, eq(cardTemplates.id, deckTemplateCards.cardTemplateId))
      .where(eq(deckTemplateCards.deckTemplateId, deckTemplateId))
      .orderBy(asc(cardTemplates.color), asc(cardTemplates.number));
  }

  async listDeckTemplateAbilities(deckTemplateId: string) {
    return this.db
      .select({
        abilityName: deckTemplateAbilities.abilityName,
        count: deckTemplateAbilities.count,
        title: abilities.title,
      })
      .from(deckTemplateAbilities)
      .innerJoin(abilities, eq(abilities.name, deckTemplateAbilities.abilityName))
      .where(eq(deckTemplateAbilities.deckTemplateId, deckTemplateId))
      .orderBy(asc(deckTemplateAbilities.abilityName));
  }

  async listPlayerDecks(playerId: string) {
    return this.db
      .select({
        id: playerDecks.id,
        name: playerDecks.name,
        isActive: playerDecks.isActive,
        baseTemplateId: playerDecks.baseTemplateId,
        baseTemplateSlug: deckTemplates.slug,
        baseTemplateName: deckTemplates.name,
      })
      .from(playerDecks)
      .innerJoin(deckTemplates, eq(deckTemplates.id, playerDecks.baseTemplateId))
      .where(eq(playerDecks.playerId, playerId))
      .orderBy(asc(playerDecks.createdAt));
  }

  async getPlayerDeckById(playerDeckId: string) {
    const rows = await this.db
      .select({
        id: playerDecks.id,
        playerId: playerDecks.playerId,
        name: playerDecks.name,
        isActive: playerDecks.isActive,
        baseTemplateId: playerDecks.baseTemplateId,
        baseTemplateSlug: deckTemplates.slug,
        baseTemplateName: deckTemplates.name,
      })
      .from(playerDecks)
      .innerJoin(deckTemplates, eq(deckTemplates.id, playerDecks.baseTemplateId))
      .where(eq(playerDecks.id, playerDeckId))
      .limit(1);
    return rows[0] ?? null;
  }

  async getPlayerDeckForPlayer(playerId: string, playerDeckId: string) {
    const rows = await this.db
      .select({
        id: playerDecks.id,
        playerId: playerDecks.playerId,
        name: playerDecks.name,
        isActive: playerDecks.isActive,
        baseTemplateId: playerDecks.baseTemplateId,
        baseTemplateSlug: deckTemplates.slug,
        baseTemplateName: deckTemplates.name,
      })
      .from(playerDecks)
      .innerJoin(deckTemplates, eq(deckTemplates.id, playerDecks.baseTemplateId))
      .where(and(eq(playerDecks.playerId, playerId), eq(playerDecks.id, playerDeckId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async getActivePlayerDeck(playerId: string) {
    const rows = await this.db
      .select({
        id: playerDecks.id,
        playerId: playerDecks.playerId,
        name: playerDecks.name,
        isActive: playerDecks.isActive,
        baseTemplateId: playerDecks.baseTemplateId,
        baseTemplateSlug: deckTemplates.slug,
        baseTemplateName: deckTemplates.name,
      })
      .from(playerDecks)
      .innerJoin(deckTemplates, eq(deckTemplates.id, playerDecks.baseTemplateId))
      .where(and(eq(playerDecks.playerId, playerId), eq(playerDecks.isActive, true)))
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * アクティブなデッキを 1 ステートメントで保証する。
   *
   * 優先順: ①既にアクティブなデッキ → そのまま / ②既存デッキ（未アクティブ）→ アクティブ化 /
   * ③デッキ無し → テンプレートからデッキ・カード・アビリティを作成。
   * 3 分岐を 1 本のデータ変更 CTE にまとめており、往復は 1 回だけ。
   * 該当が無い（テンプレート未投入など）場合は null を返す。
   */
  async ensureActivePlayerDeck(playerId: string, templateSlug: string) {
    const rows = await this.db.execute(sql`
      WITH active AS (
        SELECT pd.id FROM player_decks pd
        WHERE pd.player_id = ${playerId}
          AND pd.is_active
        LIMIT 1
      ),
      candidate AS (
        SELECT pd.id FROM player_decks pd
        WHERE pd.player_id = ${playerId}
          AND NOT EXISTS (SELECT 1 FROM active)
        ORDER BY pd.created_at, pd.id
        LIMIT 1
      ),
      activated AS (
        UPDATE player_decks pd
        SET is_active = true
        WHERE pd.id = (SELECT id FROM candidate)
        RETURNING pd.id
      ),
      tpl AS (
        SELECT dt.id, dt.slug, dt.name FROM deck_templates dt
        WHERE dt.slug = ${templateSlug}
          AND NOT EXISTS (SELECT 1 FROM active)
          AND NOT EXISTS (SELECT 1 FROM candidate)
      ),
      created AS (
        INSERT INTO player_decks (player_id, base_template_id, name, is_active)
        SELECT ${playerId}::uuid, tpl.id, tpl.name || ' Deck', true
        FROM tpl
        RETURNING id, name, base_template_id
      ),
      created_cards AS (
        INSERT INTO player_deck_cards (player_deck_id, card_template_id, count)
        SELECT created.id, dtc.card_template_id, dtc.count
        FROM created, deck_template_cards dtc, tpl
        WHERE dtc.deck_template_id = tpl.id
        RETURNING 1
      ),
      created_abilities AS (
        INSERT INTO player_deck_abilities (player_deck_id, ability_name, count)
        SELECT created.id, dta.ability_name, dta.count
        FROM created, deck_template_abilities dta, tpl
        WHERE dta.deck_template_id = tpl.id
        RETURNING 1
      )
      SELECT pd.id,
             pd.player_id AS "playerId",
             pd.name,
             true AS "isActive",
             pd.base_template_id AS "baseTemplateId",
             dt.slug AS "baseTemplateSlug",
             dt.name AS "baseTemplateName"
      FROM player_decks pd
      JOIN deck_templates dt ON dt.id = pd.base_template_id
      WHERE pd.id IN (SELECT id FROM active) OR pd.id IN (SELECT id FROM activated)
      UNION ALL
      SELECT created.id,
             ${playerId}::uuid,
             created.name,
             true,
             created.base_template_id,
             tpl.slug,
             tpl.name
      FROM created, tpl
      LIMIT 1
    `);
    return (rows as unknown as PlayerDeckRow[])[0] ?? null;
  }

  async createPlayerDeck(input: {
    playerId: string;
    baseTemplateId: string;
    name: string;
    isActive: boolean;
  }) {
    const rows = await this.db
      .insert(playerDecks)
      .values(input)
      .returning({ id: playerDecks.id });
    return rows[0] ?? null;
  }

  async createPlayerDeckCards(rows: Array<{ playerDeckId: string; cardTemplateId: string; count: number }>) {
    if (rows.length === 0) return;
    await this.db.insert(playerDeckCards).values(rows);
  }

  async createPlayerDeckAbilities(rows: Array<{ playerDeckId: string; abilityName: string; count: number }>) {
    if (rows.length === 0) return;
    await this.db.insert(playerDeckAbilities).values(rows);
  }

  async listPlayerDeckCards(playerDeckId: string) {
    return this.db
      .select({
        cardTemplateId: playerDeckCards.cardTemplateId,
        count: playerDeckCards.count,
        color: cardTemplates.color,
        number: cardTemplates.number,
        slug: cardTemplates.slug,
      })
      .from(playerDeckCards)
      .innerJoin(cardTemplates, eq(cardTemplates.id, playerDeckCards.cardTemplateId))
      .where(eq(playerDeckCards.playerDeckId, playerDeckId))
      .orderBy(asc(cardTemplates.color), asc(cardTemplates.number));
  }

  async listPlayerDeckAbilities(playerDeckId: string) {
    return this.db
      .select({
        abilityName: playerDeckAbilities.abilityName,
        count: playerDeckAbilities.count,
        title: abilities.title,
      })
      .from(playerDeckAbilities)
      .innerJoin(abilities, eq(abilities.name, playerDeckAbilities.abilityName))
      .where(eq(playerDeckAbilities.playerDeckId, playerDeckId))
      .orderBy(asc(playerDeckAbilities.abilityName));
  }

  async deactivatePlayerDecks(playerId: string) {
    await this.db.update(playerDecks).set({ isActive: false }).where(eq(playerDecks.playerId, playerId));
  }

  async setPlayerDeckActive(playerDeckId: string, isActive: boolean) {
    await this.db.update(playerDecks).set({ isActive }).where(eq(playerDecks.id, playerDeckId));
  }

  async setRoomSelectedDeck(roomId: number, selectedDeckId: string | null) {
    await this.db.update(rooms).set({ selectedDeckId }).where(eq(rooms.id, roomId));
  }
}

