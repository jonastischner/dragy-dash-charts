// Einblendung für zwei Videos in einem Bild (Export und Vorschau).
import {
  Pen,
  resolveStyle,
  formatDelta,
  formatStageTime,
  drawProgress,
  type Ctx2D,
  type OverlaySize,
  type OverlayState,
  type OverlayStyleInput,
} from "./overlay";

export interface SideBySideOverlayOptions {
  labelA?: string;
  labelB?: string;
  align: "launch" | "distance";
  style?: OverlayStyleInput;
}

export function drawSideBySideOverlay(
  ctx: Ctx2D,
  size: OverlaySize,
  a: OverlayState,
  b: OverlayState,
  o: SideBySideOverlayOptions,
): void {
  const st = resolveStyle(o.style);
  const vertical = size.height > size.width;
  const u = vertical ? size.width / 1080 : size.height / 1080;
  ctx.save();
  ctx.scale(u, u);
  const p = new Pen(ctx, st);
  const W = size.width / u;
  const H = size.height / u;
  const cw = vertical ? W : W / 2;
  const ch = vertical ? H / 2 : H;

  const half = (
    x0: number,
    y0: number,
    s: OverlayState,
    label: string | undefined,
    color: string,
    lower: boolean,
  ) => {
    const M = 48;
    const base = y0 + ch - (vertical && !lower ? 92 : vertical ? 150 : 108);
    const g = ctx.createLinearGradient(0, y0 + ch - 330, 0, y0 + ch);
    g.addColorStop(0, p.shade(0));
    g.addColorStop(0.5, p.shade(0.45));
    g.addColorStop(1, p.shade(0.86));
    ctx.fillStyle = g;
    ctx.fillRect(x0, y0 + ch - 330, cw, 330);
    if (label) {
      const t = p.fit(label, 34, 800, cw - 2 * M - 60);
      const w = p.width(t, 34, 800) + 44;
      p.plate(x0 + M, y0 + (vertical && !lower ? H * 0.06 : 48), w, 58, color);
      p.text(t, x0 + M + w / 2 + 6, y0 + (vertical && !lower ? H * 0.06 : 48) + 41, 34, {
        color: st.onAccent,
        weight: 800,
        align: "center",
      });
    }
    const w = p.digits(String(Math.round(s.speedKmh)), x0 + M - 5, base, 128);
    p.text("km/h", x0 + M + w + 8, base, 30, { color: st.textDim, weight: 600 });
    const done = s.phase === "finished";
    const ms = s.stageMs ?? s.driveMs;
    p.digits(
      s.phase === "pre" ? "0:00" : formatStageTime(ms, done ? 2 : 1, st.decimal),
      x0 + cw - M,
      base,
      78,
      {
        align: "right",
        color: done ? color : st.text,
      },
    );
  };
  half(0, 0, a, o.labelA, st.accent, false);
  half(W - cw, H - ch, b, o.labelB, st.ghost, true);

  // Trennlinie und Differenz in der Mitte: aus Sicht von A am selben Ort.
  ctx.fillStyle = p.shade(1);
  if (vertical) ctx.fillRect(0, H / 2 - 3, W, 6);
  else ctx.fillRect(W / 2 - 3, 0, 6, H);
  if (a.deltaMs !== null && st.show.delta) {
    const d = a.deltaMs;
    const even = Math.abs(d) < 50;
    // Mit Namen: Betrag und wer vorn liegt – ein Vorzeichen allein sagt nicht, für wen es gilt.
    const lead = d < 0 ? o.labelA : o.labelB;
    const named = !!o.labelA && !!o.labelB && !even;
    const txt = formatDelta(d, a.phase === "finished" ? 2 : 1, st.decimal).slice(named ? 1 : 0);
    const color = even
      ? st.text
      : named
        ? d < 0
          ? st.accent
          : st.ghost
        : d < 0
          ? st.faster
          : st.slower;
    const sz = 88;
    const cap = named ? p.fit(`${lead} vorn`, 28, 700, 420) : "";
    const bw = Math.max(260, p.digitsWidth(txt, sz) + 90, p.width(cap, 28, 700) + 80);
    const bh = named ? 150 : 116;
    const cy = H / 2;
    p.plate(W / 2 - bw / 2 - bh * 0.11, cy - bh / 2, bw, bh, p.shade(1));
    p.digits(txt, W / 2, cy + (named ? 14 : sz * 0.36), sz, { align: "center", color });
    if (named) p.text(cap, W / 2, cy + 56, 28, { align: "center", weight: 700 });
  }
  if (st.show.progress)
    drawProgress(p, 48, H - (vertical ? 84 : 44), W - 96, 10, { ...a, ghostProgress: b.progress });
  ctx.restore();
}
