import { redirect } from "react-router";

export const meta = () => [{ title: "Rooms" }];

/**
 * ルーム一覧は `/` が兼ねている（作成フォームと一覧が同じ画面）。
 * `/rooms` は導線として残すが、同じ画面を二重実装しないよう `/` へ転送する。
 */
export function loader() {
  throw redirect("/");
}

export default function RoomsIndexRoute() {
  return null;
}
