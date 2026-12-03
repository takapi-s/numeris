import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/index.tsx"),
  route("/player/setup", "routes/player.setup/route.tsx"),
  route("/rooms", "routes/rooms.tsx"),
  route("/rooms/:roomID", "routes/rooms.$roomID/route.tsx"),
  route("/game/:roomID", "routes/game.$roomID/route.tsx"),
  // ボタン操作ログ（Phase 2）。resource route なので UI を持たない。
  route("/api/ui-events", "routes/api.ui-events.tsx"),
] satisfies RouteConfig;
