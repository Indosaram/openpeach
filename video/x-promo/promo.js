window.buildPromo = () => {
  const DUR = 18.5;
  const tl = gsap.timeline({ paused: true });
  const S = { y: 62, s: 0.88 };

  gsap.set(".node", { xPercent: -50, yPercent: -50 });
  gsap.set("#paint-tag", { xPercent: -50 });

  const pix = document.getElementById("pix");
  const COLS = 6;
  const ROWS = 12;
  const TW = 360 / COLS;
  const TH = 750 / ROWS;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const t = document.createElement("div");
      t.className = "tile";
      Object.assign(t.style, {
        left: c * TW + "px",
        top: r * TH + "px",
        width: TW + 0.5 + "px",
        height: TH + 0.5 + "px",
        backgroundPosition: -c * TW + "px " + -r * TH + "px",
      });
      pix.appendChild(t);
    }
  }

  const capIn = (id, t) =>
    tl.fromTo(id, { opacity: 0, y: 46, scale: 1.08, filter: "blur(10px)" }, { opacity: 1, y: 0, scale: 1, filter: "blur(0px)", duration: 0.38, ease: "expo.out" }, t);
  const capOut = (id, t) =>
    tl.fromTo(id, { opacity: 1, y: 0, filter: "blur(0px)" }, { opacity: 0, y: -34, filter: "blur(8px)", duration: 0.14, ease: "power2.in", immediateRender: false }, t);

  tl.fromTo("#stage", { scale: 1 }, { scale: 1.05, duration: 14.4, ease: "sine.inOut" }, 0);
  tl.fromTo("#grid", { backgroundPosition: "0px 0px" }, { backgroundPosition: "0px -180px", duration: DUR, ease: "none" }, 0);

  // Beat 1: the phone is on screen at frame 0, cracks, and its bezel shatters into a browser window.
  tl.fromTo("#phone", { rotationY: -22, rotationX: 8, scale: 1.04 }, { rotationY: 10, rotationX: -3, scale: 1, duration: 0.8, ease: "power3.out" }, 0);
  tl.fromTo("#crack", { opacity: 0 }, { opacity: 1, duration: 0.06 }, 0.5);
  tl.fromTo("#phone", { x: 0 }, { x: 7, duration: 0.04, ease: "power1.inOut", yoyo: true, repeat: 3 }, 0.5);
  tl.fromTo("#crack", { opacity: 1 }, { opacity: 0, duration: 0.08, immediateRender: false }, 0.82);
  const SHARDS = [
    ["#sh-a", -420, -330, -38, 30],
    ["#sh-b", 420, -380, 34, -26],
    ["#sh-c", 460, 400, 42, 24],
    ["#sh-d", -460, 360, -34, -30],
  ];
  for (const [id, x, y, rz, ry] of SHARDS) {
    tl.fromTo(id, { x: 0, y: 0, rotation: 0, rotationY: 0, opacity: 1 }, { x, y, rotation: rz, rotationY: ry, duration: 0.9, ease: "expo.out" }, 0.8);
    tl.fromTo(id, { opacity: 1 }, { opacity: 0, duration: 0.35, ease: "power1.in", immediateRender: false }, 1.1);
  }
  tl.fromTo("#phone", { rotationY: 10, rotationX: -3 }, { rotationY: 0, rotationX: 0, duration: 0.5, ease: "expo.out", immediateRender: false }, 0.8);
  tl.fromTo("#scr", { y: 0, scale: 1 }, { y: S.y, scale: S.s, duration: 0.6, ease: "expo.out" }, 0.84);
  tl.fromTo("#shadow", { opacity: 1 }, { opacity: 0, duration: 0.2 }, 0.8);
  tl.fromTo("#win", { scaleX: 0.42, scaleY: 0.9, opacity: 0 }, { scaleX: 1, scaleY: 1, opacity: 1, duration: 0.62, ease: "expo.out" }, 0.82);
  tl.fromTo("#tab-lm .bar", { opacity: 0 }, { opacity: 1, duration: 0.15 }, 1.15);
  tl.fromTo("#stage", { y: 0 }, { y: 10, duration: 0.07, ease: "power2.out", yoyo: true, repeat: 1 }, 0.82);
  capOut("#c1", 0.92);
  capIn("#c2", 1.04);
  capOut("#c2", 2.84);

  // Beat 2: "No simulator. No VM." with hard tab cuts between the three real apps.
  tl.set("#c3", { opacity: 1 }, 3.0);
  tl.fromTo("#c3a", { opacity: 0, scale: 1.6, filter: "blur(12px)" }, { opacity: 1, scale: 1, filter: "blur(0px)", duration: 0.32, ease: "expo.out" }, 3.0);
  tl.fromTo("#c3b", { opacity: 0, scale: 1.9, filter: "blur(12px)" }, { opacity: 1, scale: 1, filter: "blur(0px)", duration: 0.32, ease: "expo.out" }, 3.42);
  const SCR = { lm: "#s-lm", rn: "#s-rn", ios: "#s-ios" };
  const cut = (key, t) => {
    for (const k of Object.keys(SCR)) {
      tl.set(SCR[k], { opacity: k === key ? 1 : 0 }, t);
      tl.set("#tab-" + k, { backgroundColor: k === key ? "#1b1b1b" : "rgba(0,0,0,0)" }, t);
      tl.set("#tab-" + k + " .bar", { opacity: k === key ? 1 : 0 }, t);
    }
    tl.fromTo("#scr", { scale: S.s * 1.05 }, { scale: S.s, duration: 0.22, ease: "expo.out", immediateRender: false }, t);
  };
  cut("rn", 3.0);
  cut("ios", 3.5);
  cut("lm", 4.0);
  cut("rn", 4.5);
  cut("ios", 5.0);
  cut("rn", 5.4);
  tl.fromTo("#c3", { opacity: 1 }, { opacity: 0, duration: 0.12, immediateRender: false }, 5.8);

  const slab = (t) => tl.fromTo("#slab", { x: -1700 }, { x: 1700, duration: 0.56, ease: "power3.inOut", immediateRender: false }, t);
  gsap.set("#slab", { x: -1700, skewX: -12 });
  slab(5.86);

  // Beat 3: RN and SwiftUI source cards collapse into one SceneTree, which is painted to pixels.
  const SWAP1 = 6.13;
  tl.set(["#rig-win", "#rig-phone"], { opacity: 0 }, SWAP1);
  tl.fromTo("#card-rn", { opacity: 0, x: -300, rotationY: 40 }, { opacity: 1, x: 0, rotationY: 0, duration: 0.6, ease: "expo.out" }, SWAP1);
  tl.fromTo("#card-sw", { opacity: 0, x: 300, rotationY: -40 }, { opacity: 1, x: 0, rotationY: 0, duration: 0.6, ease: "expo.out" }, SWAP1 + 0.06);
  tl.fromTo("#card-rn .ln", { opacity: 0, x: -18 }, { opacity: 1, x: 0, duration: 0.25, ease: "power2.out", stagger: 0.05 }, SWAP1 + 0.2);
  tl.fromTo("#card-sw .ln", { opacity: 0, x: -18 }, { opacity: 1, x: 0, duration: 0.25, ease: "power2.out", stagger: 0.05 }, SWAP1 + 0.26);
  capIn("#c4", 6.2);
  capOut("#c4", 7.34);

  tl.fromTo("#card-rn", { x: 0, y: 0, scale: 1, opacity: 1 }, { x: 240, y: -280, scale: 0.12, opacity: 0, duration: 0.38, ease: "power3.in", immediateRender: false }, 7.34);
  tl.fromTo("#card-sw", { x: 0, y: 0, scale: 1, opacity: 1 }, { x: -240, y: -280, scale: 0.12, opacity: 0, duration: 0.38, ease: "power3.in", immediateRender: false }, 7.34);
  tl.set("#tree", { opacity: 1 }, 7.64);
  tl.fromTo(".node.root", { scale: 0 }, { scale: 1, duration: 0.4, ease: "back.out(2.4)" }, 7.64);
  tl.fromTo("#stage", { y: 0 }, { y: 8, duration: 0.06, ease: "power2.out", yoyo: true, repeat: 1, immediateRender: false }, 7.66);
  tl.fromTo(".edge", { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 0.28, ease: "power2.out", stagger: 0.035 }, 7.74);
  tl.fromTo(".node.kid", { scale: 0, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.32, ease: "back.out(2)", stagger: 0.04 }, 7.84);
  capIn("#c5", 7.44);
  capOut("#c5", 8.8);

  const nodes = gsap.utils.toArray(".node");
  nodes.forEach((n, i) => {
    const nx = parseFloat(n.style.left);
    const ny = parseFloat(n.style.top);
    const tx = 540 + ((i % 3) - 1) * 110;
    const ty = 780 + (Math.floor(i / 3) - 1) * 230;
    tl.fromTo(n, { x: 0, y: 0, scale: 1, opacity: 1 }, { x: tx - nx, y: ty - ny, scale: 0.35, opacity: 0, duration: 0.42, ease: "power3.in", immediateRender: false }, 8.84 + i * 0.015);
  });
  tl.fromTo("#tree-svg", { opacity: 1 }, { opacity: 0, duration: 0.25, immediateRender: false }, 8.84);
  tl.fromTo("#pix .tile", { scale: 0, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.34, ease: "power3.out", stagger: { each: 0.011, grid: [ROWS, COLS], from: "center" } }, 9.12);
  tl.fromTo("#stage", { y: 0 }, { y: 10, duration: 0.07, ease: "power2.out", yoyo: true, repeat: 1, immediateRender: false }, 9.5);
  capIn("#c6", 8.94);
  tl.fromTo("#paint-tag", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.3, ease: "power2.out" }, 9.75);
  capOut("#c6", 10.82);
  tl.fromTo("#rig-pix", { scale: 1, opacity: 1 }, { scale: 1.18, opacity: 0, duration: 0.2, ease: "power2.in", immediateRender: false }, 10.82);

  // Beat 4: three real apps fan out as browser windows.
  const FAN = [
    ["#bw-lm", -228, -8, 0.86, 11.02],
    ["#bw-ios", 228, 8, 0.86, 11.1],
    ["#bw-rn", 0, 0, 1, 11.18],
  ];
  for (const [id, x, r, s, t] of FAN) {
    tl.fromTo(id, { opacity: 0, x: x * 0.3, y: 620, rotation: r * 3, rotationX: 45, scale: s * 0.8 }, { opacity: 1, x, y: 0, rotation: r, rotationX: 0, scale: s, duration: 0.75, ease: "expo.out" }, t);
    tl.fromTo(id, { x }, { x: x * 1.03, duration: 2.6, ease: "sine.inOut", immediateRender: false }, t + 0.75);
  }
  tl.fromTo("#bw-rn", { scale: 1 }, { scale: 1.04, duration: 2.6, ease: "sine.inOut", immediateRender: false }, 11.93);
  capIn("#c7", 11.12);
  capOut("#c7", 14.2);

  slab(14.25);
  const SWAP2 = 14.52;
  tl.set("#stage", { opacity: 0 }, SWAP2);
  tl.set("#end", { opacity: 1 }, SWAP2);

  // End card: mark, wordmark, one-line pitch, typed CLI, repo URL; fully built by ~16.0 s and held.
  tl.fromTo("#end-mark", { scale: 0, rotation: -24 }, { scale: 1, rotation: 0, duration: 0.6, ease: "back.out(1.9)" }, 14.6);
  tl.fromTo("#end-word", { opacity: 0, y: 70, filter: "blur(14px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.5, ease: "expo.out" }, 14.72);
  tl.fromTo("#end-line", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }, 14.92);
  tl.fromTo("#end-cli", { opacity: 0, scaleX: 0.7 }, { opacity: 1, scaleX: 1, duration: 0.4, ease: "expo.out" }, 15.02);
  tl.fromTo("#end-url", { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }, 15.7);

  const CMD = "bunx openpeach run ./your-app";
  const TYPE_AT = 15.12;
  const CPS = 38;
  const cliEl = document.getElementById("cli-text");
  const caretEl = document.getElementById("caret");
  const clock = { t: 0 };
  tl.fromTo(
    clock,
    { t: 0 },
    {
      t: DUR,
      duration: DUR,
      ease: "none",
      onUpdate: () => {
        const t = clock.t;
        const n = Math.max(0, Math.min(CMD.length, Math.floor((t - TYPE_AT) * CPS)));
        cliEl.textContent = CMD.slice(0, n);
        const typing = n > 0 && n < CMD.length;
        caretEl.style.opacity = typing || Math.floor(t * 2.4) % 2 === 0 ? "1" : "0";
      },
    },
    0,
  );

  return tl;
};
