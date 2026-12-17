window.buildHero = (L) => {
  const DUR = 12;
  const tl = gsap.timeline({ paused: true });

  const PH = L.pw * 2.083;
  const depth = {
    C: { z: 30, b: 1, blur: 0 },
    R: { z: 20, b: 0.78, blur: 0 },
    B: { z: 5, b: 0.42, blur: 2.5 },
  };
  const at = (name, extra = {}) => {
    const s = L.st[name];
    const d = depth[name];
    return {
      x: s.x,
      y: s.y,
      scale: s.s,
      opacity: 1,
      filter: `brightness(${d.b}) blur(${d.blur}px)`,
      ...extra,
    };
  };
  const far = (extra = {}) => ({
    x: L.vp.x,
    y: L.vp.y,
    scale: 0.12,
    opacity: 0,
    filter: "brightness(0.3) blur(14px)",
    ...extra,
  });

  const phones = ["#ph-lm", "#ph-rn", "#ph-ios"];
  gsap.set(phones, { xPercent: -50, yPercent: -50, transformOrigin: "50% 50%" });

  // Beat 1 (0.1-1.7): wordmark slams in, phones fly in from depth.
  const letters = gsap.utils.toArray(".ltr");
  const LTR_OFF = { opacity: 0, scale: 2.6, filter: "blur(22px)" };
  const LTR_ON = { opacity: 1, scale: 1, filter: "blur(0px)" };
  tl.fromTo(letters, LTR_OFF, { ...LTR_ON, duration: 0.5, ease: "expo.out", stagger: 0.04 }, 0.1);
  tl.fromTo("#wm", { y: 0 }, { y: 9, duration: 0.07, ease: "power2.out", yoyo: true, repeat: 1 }, 0.36);

  tl.set("#ph-ios", { zIndex: depth.B.z }, 0);
  tl.set("#ph-rn", { zIndex: depth.R.z }, 0);
  tl.set("#ph-lm", { zIndex: depth.C.z }, 0);
  tl.fromTo("#ph-ios", far(), { ...at("B"), duration: 1.1, ease: "expo.out" }, 0.3);
  tl.fromTo("#ph-rn", far(), { ...at("R"), duration: 1.1, ease: "expo.out" }, 0.45);
  tl.fromTo(
    "#ph-lm",
    at("C", { y: L.st.C.y + PH * 0.45, scale: 2.3, opacity: 0, filter: "brightness(1) blur(18px)" }),
    { ...at("C"), duration: 1.0, ease: "expo.out" },
    0.6,
  );

  // Beat 2 (1.6-4.5): terminal types the command; carousel brings RN/Expo to centre.
  tl.fromTo("#slot-run", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power2.out" }, 1.6);
  tl.fromTo("#run-sub", { opacity: 0, filter: "blur(6px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.18, ease: "power2.out" }, 3.15);
  tl.fromTo("#slot-run", { opacity: 1, filter: "blur(0px)" }, { opacity: 0, filter: "blur(8px)", duration: 0.18, ease: "power2.in", immediateRender: false }, 4.45);

  const ROT = 3.35;
  const ROT_D = 0.85;
  tl.fromTo("#ph-rn", at("R"), { ...at("C"), duration: ROT_D, ease: "power3.inOut", immediateRender: false }, ROT);
  tl.fromTo("#ph-lm", at("C"), { ...at("B"), duration: ROT_D, ease: "power3.inOut", immediateRender: false }, ROT);
  tl.fromTo("#ph-ios", at("B"), { ...at("R"), duration: ROT_D, ease: "power3.inOut", immediateRender: false }, ROT);
  tl.set("#ph-rn", { zIndex: depth.C.z }, ROT + ROT_D * 0.35);
  tl.set("#ph-lm", { zIndex: depth.B.z }, ROT + ROT_D * 0.5);
  tl.set("#ph-ios", { zIndex: depth.R.z }, ROT + ROT_D * 0.5);

  // Beat 3 (4.6-8.0): the centre phone explodes into its layers, then snaps back.
  const RECEDE = 4.6;
  const RETURN = 7.75;
  const dimmed = (name) => at(name, { scale: L.st[name].s * 0.86, opacity: 0.45, filter: "brightness(0.3) blur(4px)" });
  tl.fromTo("#ph-lm", at("B"), { ...dimmed("B"), duration: 0.6, ease: "power2.inOut", immediateRender: false }, RECEDE);
  tl.fromTo("#ph-ios", at("R"), { ...dimmed("R"), duration: 0.6, ease: "power2.inOut", immediateRender: false }, RECEDE);
  tl.fromTo("#ph-lm", dimmed("B"), { ...at("B"), duration: 0.6, ease: "power2.inOut", immediateRender: false }, RETURN);
  tl.fromTo("#ph-ios", dimmed("R"), { ...at("R"), duration: 0.6, ease: "power2.inOut", immediateRender: false }, RETURN);

  const TILT = { rotationX: 54, rotationZ: -34, scale: 0.8, y: -PH * 0.04 };
  const FLAT = { rotationX: 0, rotationZ: 0, scale: 1, y: 0 };
  tl.fromTo("#rn-3d", FLAT, { ...TILT, duration: 0.7, ease: "power3.inOut" }, 4.7);
  const SPREAD = L.spread;
  tl.fromTo("#rn-px", { z: 0 }, { z: -SPREAD, duration: 0.9, ease: "expo.out" }, 5.25);
  tl.fromTo("#rn-ir", { z: 0, opacity: 0 }, { z: SPREAD * 0.35, opacity: 1, duration: 0.9, ease: "expo.out" }, 5.33);
  tl.fromTo("#rn-src", { z: 0, opacity: 0 }, { z: SPREAD * 1.25, opacity: 1, duration: 0.9, ease: "expo.out" }, 5.41);
  const tags = ["#tag-src", "#tag-ir", "#tag-px"];
  tl.fromTo(tags, { opacity: 0 }, { opacity: 1, duration: 0.25, ease: "power2.out", stagger: 0.08 }, 5.6);
  tl.fromTo(tags, { opacity: 1 }, { opacity: 0, duration: 0.12, ease: "power2.in", immediateRender: false }, 6.95);

  const SNAP = 7.0;
  tl.fromTo("#rn-px", { z: -SPREAD }, { z: 0, duration: 0.3, ease: "power4.in", immediateRender: false }, SNAP);
  tl.fromTo("#rn-ir", { z: SPREAD * 0.35, opacity: 1 }, { z: 0, opacity: 0, duration: 0.3, ease: "power4.in", immediateRender: false }, SNAP);
  tl.fromTo("#rn-src", { z: SPREAD * 1.25, opacity: 1 }, { z: 0, opacity: 0, duration: 0.3, ease: "power4.in", immediateRender: false }, SNAP);
  tl.fromTo("#rn-3d", TILT, { ...FLAT, duration: 0.65, ease: "expo.out", immediateRender: false }, SNAP + 0.3);
  tl.fromTo("#rn-jolt", { y: 0 }, { y: 12, duration: 0.07, ease: "power2.out", yoyo: true, repeat: 1 }, SNAP + 0.3);

  tl.fromTo("#slot-pipe", { opacity: 0 }, { opacity: 1, duration: 0.01 }, 5.25);
  tl.fromTo(".pipe-row", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power2.out", stagger: 0.12 }, 5.35);
  tl.fromTo("#slot-pipe", { opacity: 1, filter: "blur(0px)" }, { opacity: 0, filter: "blur(8px)", duration: 0.18, ease: "power2.in", immediateRender: false }, 7.6);

  // Beat 4 (8.1-10.7): proof counts up.
  const PROOF = 8.15;
  tl.fromTo("#slot-proof", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power2.out" }, PROOF);
  const count = { n: 0 };
  const numEl = document.getElementById("apps-n");
  const ticks = gsap.utils.toArray(".tick");
  const paint = () => {
    const n = Math.round(count.n);
    numEl.textContent = String(n);
    ticks.forEach((t, i) => (t.style.background = i < n ? "var(--peach)" : "var(--s3)"));
  };
  tl.fromTo(count, { n: 0 }, { n: 16, duration: 1.1, ease: "power2.out", onUpdate: paint }, PROOF + 0.15);
  tl.fromTo("#stat-diff", { opacity: 0, filter: "blur(10px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2, ease: "power2.out" }, PROOF + 1.3);
  tl.fromTo("#slot-proof", { opacity: 1, filter: "blur(0px)" }, { opacity: 0, filter: "blur(8px)", duration: 0.2, ease: "power2.in", immediateRender: false }, 10.7);

  // Beat 5 (10.9-11.95): everything leaves to the exact opening frame.
  tl.fromTo("#ph-lm", at("B"), { ...far(), duration: 0.6, ease: "power3.in", immediateRender: false }, 10.95);
  tl.fromTo("#ph-ios", at("R"), { ...far(), duration: 0.6, ease: "power3.in", immediateRender: false }, 11.0);
  tl.fromTo(
    "#ph-rn",
    at("C"),
    { ...at("C", { y: L.st.C.y + PH * 0.45, scale: 2.3, opacity: 0, filter: "brightness(1) blur(18px)" }), duration: 0.6, ease: "power3.in", immediateRender: false },
    11.05,
  );
  tl.fromTo(letters, LTR_ON, { ...LTR_OFF, duration: 0.4, ease: "power3.in", stagger: 0.03, immediateRender: false }, 11.25);

  // Slow camera push across the story, pulled back during the exit so the seam lands on scale 1.
  tl.fromTo("#stage", { scale: 1 }, { scale: 1.045, duration: 10.9, ease: "sine.inOut" }, 0);
  tl.fromTo("#stage", { scale: 1.045 }, { scale: 1, duration: 1.0, ease: "power2.inOut", immediateRender: false }, 10.9);

  const CMD = "bunx openpeach run ./your-app";
  const TYPE_AT = 1.85;
  const TYPE_CPS = 24;
  const cmdEl = document.getElementById("cmd-text");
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
        const typed = Math.max(0, Math.min(CMD.length, Math.floor((t - TYPE_AT) * TYPE_CPS)));
        cmdEl.textContent = CMD.slice(0, typed);
        const typing = typed > 0 && typed < CMD.length;
        caretEl.style.opacity = typing || Math.floor(t * 2.4) % 2 === 0 ? "1" : "0";
      },
    },
    0,
  );

  return tl;
};
