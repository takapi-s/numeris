/** 手札から上へ持ち上げて「場」に出す操作の判定。 */

/** これ以上持ち上げたら場へのドロップとみなす（px）。 */
export const DROP_THRESHOLD = 120;

export type DropDecision = "play" | "cancel";

/**
 * ドラッグの縦移動量から、ドロップで出すか戻すかを決める。
 * 出せないカードは、どれだけ持ち上げても戻す。
 */
export function dropTargetFor(dy: number, canPlay: boolean): DropDecision {
  if (!canPlay) return "cancel";
  return dy >= DROP_THRESHOLD ? "play" : "cancel";
}

/** 場のドロップゾーンを強調するか。 */
export function isOverDropZone(dy: number, canPlay: boolean): boolean {
  return dropTargetFor(dy, canPlay) === "play";
}
