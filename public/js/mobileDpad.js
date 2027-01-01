/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 主世界和控件编辑器共用方向盘画法。只负责绘制，不绑定触控或改动输入状态。
(() => {
  const DEAD_ZONE = 0.18;
  const SPRINT_LINE = 2;

  /**
   * i18n 文案（缺词条时用兜底）——盘外标注（加速/前/后）的文字
   */
  function hintText(key, fallback) {
    try {
      if (window.i18n && typeof window.i18n.t === 'function') {
        const v = window.i18n.t(key);
        if (v && v !== key) return v;
      }
    } catch (e) {}
    return fallback;
  }

  /**
   * 盘面绘制：十字分区 + 死区圈 + 四向图标 + 按下高亮/键位圆点
   * 默认态不留"把手"（按钮不是滑钮）；▲▼ 绿=行进、↺↻ 青=转身
   */
  function draw(cv, { width, height, dir = 0, sprint = false, deadZone = DEAD_ZONE, sprintLine = SPRINT_LINE } = {}) {
    const ctx = cv?.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(width || cv.parentElement?.clientWidth || 150));
    const h = Math.max(1, Math.round(height || cv.parentElement?.clientHeight || 150));
    const R = Math.min(w, h) / 2 - 2;
    if (R <= 0) return;
    const k = R / 84;

    // 盘外同时预留上拉加速提示与下方方向文字，画布不捕获触控。
    const extra = Math.ceil(R * 1.55);
    const totalH = h + extra + Math.ceil(34 * k);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(totalH * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(totalH * dpr);
    }
    cv.style.top = -extra + 'px';
    cv.style.height = totalH + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, totalH);

    const cx = w / 2, cy = extra + h / 2; // 盘心

    // 按下高亮（90° 扇区；绿=行进，青=转身）
    if (dir !== 0) {
      const centers = { 1: -Math.PI / 2, 2: Math.PI / 2, 3: Math.PI, 4: 0 };
      const a = centers[dir];
      ctx.beginPath();
      ctx.arc(cx, cy, R, a - Math.PI / 4, a + Math.PI / 4);
      ctx.arc(cx, cy, deadZone * R, a + Math.PI / 4, a - Math.PI / 4, true);
      ctx.closePath();
      ctx.fillStyle = (dir <= 2) ? 'rgba(131,246,212,0.34)' : 'rgba(168,232,255,0.34)';
      ctx.fill();
    }

    // 十字分区线（两条 45° 对角线切出四向扇区）+ 中心死区圈
    const d = R * Math.SQRT1_2;
    ctx.strokeStyle = 'rgba(233,249,255,0.34)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx - d, cy - d); ctx.lineTo(cx + d, cy + d); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - d, cy + d); ctx.lineTo(cx + d, cy - d); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, deadZone * R, 0, Math.PI * 2); ctx.stroke();

    // 四向标识：上下=行进（绿）▲▼，左右=转向（青）↺↻
    ctx.fillStyle = '#83f6d4';
    ctx.font = `${Math.round(20 * k)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('▲', cx, cy - R * 0.62);
    ctx.fillText('▼', cx, cy + R * 0.62);
    drawTurnArrow(ctx, cx - R * 0.62, cy, false, '#a8e8ff', 1.18 * k);
    drawTurnArrow(ctx, cx + R * 0.62, cy, true, '#a8e8ff', 1.18 * k);

    // 【盘外标注·草图版】自上而下：「加速」字压在触发线上 + 「前」标
    // 「加速」组仅按住前进键时显示（12-17 拍板）；越过线整组转黄
    const lineY = cy - sprintLine * R;
    ctx.save();
    ctx.shadowColor = '#071b29';
    ctx.shadowBlur = 3;
    if (dir === 1) {
      const sprinting = sprint;
      const half = R * 1.05;
      ctx.strokeStyle = sprinting ? 'rgba(255,226,122,0.7)' : 'rgba(232,249,255,0.74)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - half, lineY);
      ctx.lineTo(cx + half, lineY);
      ctx.stroke();
      ctx.fillStyle = sprinting ? 'rgba(255,226,122,0.95)' : 'rgba(242,249,255,0.95)';
      ctx.font = `${Math.max(10, Math.round(14 * k))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(hintText('world.dpadSprintLabel', '加速'), cx, lineY - 14 * k);
    }
    // 「前 / 后」方向标（常显，同演示页观感；文案走 i18n）
    ctx.fillStyle = 'rgba(234,250,255,0.90)';
    ctx.font = `${Math.max(10, Math.round(13 * k))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(hintText('world.dpadFrontLabel', '前'), cx, cy - R - 24 * k);
    ctx.fillText(hintText('world.dpadBackLabel', '后'), cx, cy + R + 24 * k);

    ctx.restore();

    // 按下键位圆点（默认态无把手）：绿=行进，青=转身；
    // 上拉加速时圆点进一步上移并转黄（=「推过头就跑」，和冲刺⚡同色系）
    if (dir !== 0) {
      const dv = ({ 1: [0, -1], 2: [0, 1], 3: [-1, 0], 4: [1, 0] })[dir];
      const running = dir === 1 && sprint;
      const off = running ? 0.78 : 0.55;
      const kx = cx + dv[0] * R * off, ky = cy + dv[1] * R * off;
      ctx.beginPath();
      ctx.arc(kx, ky, R * 0.13, 0, Math.PI * 2);
      if (running) { ctx.fillStyle = 'rgba(255,220,60,0.85)'; ctx.strokeStyle = '#ffe27a'; }
      else if (dir >= 3) { ctx.fillStyle = 'rgba(110,215,235,0.8)'; ctx.strokeStyle = '#8fe4f2'; }
      else { ctx.fillStyle = 'rgba(78,207,160,0.8)'; ctx.strokeStyle = '#7ee0b4'; }
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  /**
   * 转向箭头（椭圆·带厚立体）：cw=true 右转（↻），false 左转（镜像=↺）
   * 扁椭圆 + 带厚暗边；不加白高光（会横跨开口搭白桥）、不加倾斜（看着歪）——2026-12-17 试出来的
   * k=图标缩放（1 = 演示页基准尺寸）
   */
  function drawTurnArrow(ctx, x, y, cw, color, k) {
    k = k || 1;
    const rx = 10.5 * k, ry = 5.6 * k;
    const sq = ry / rx;
    const A0 = -Math.PI / 4, A1 = Math.PI * 1.25; // 主弧 270°，开口朝上

    const strokeArc = (dy, a0, a1, col, lw) => {
      ctx.save();
      ctx.translate(x, y + dy * k);
      if (!cw) ctx.scale(-1, 1);
      ctx.beginPath();
      ctx.save();
      ctx.scale(1, sq);
      ctx.arc(0, 0, rx, a0, a1, false);
      ctx.restore();
      ctx.strokeStyle = col;
      ctx.lineWidth = lw * k;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    };

    strokeArc(1.2, A0, A1, 'rgba(0,0,0,0.32)', 2.3);  // 带厚底边（暗）——立体感来源
    strokeArc(0, A0, A1, color, 2);                    // 主弧

    // 箭头（在主弧终点，沿椭圆切线）
    ctx.save();
    ctx.translate(x, y);
    if (!cw) ctx.scale(-1, 1);
    const ae = A1;
    const px = Math.cos(ae) * rx, py = Math.sin(ae) * ry;
    let tx = -Math.sin(ae) * rx, ty = Math.cos(ae) * ry;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl; ty /= tl;
    const s = 5 * k;
    ctx.beginPath();
    ctx.moveTo(px + tx * s, py + ty * s);
    ctx.lineTo(px - ty * s * 0.65, py + tx * s * 0.65);
    ctx.lineTo(px + ty * s * 0.65, py - tx * s * 0.65);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  window.MobileDpad = { draw, drawTurnArrow, DEAD_ZONE, SPRINT_LINE };
})();
