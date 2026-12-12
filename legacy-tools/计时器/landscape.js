// The landscape is decorative. Only redraw when the viewport or palette changes.
(() => {
  const canvas = document.getElementById('landscape');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    ctx.scale(ratio, ratio);
    const dark = document.documentElement.dataset.theme === 'dark';
    const horizon = h * .82;
    const compact = w < 960;
    const scale = document.querySelector('.scale');
    const sunX = w * (compact ? .919 : .832);
    const sunY = compact ? Math.min(.51 * h, scale.getBoundingClientRect().top + scrollY + 25) : .51 * h;
    const unit = Math.min(w / 1260, h / 800);
    let seed = 42;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    function wash(y, end, colors) {
      const gradient = ctx.createLinearGradient(0, y, 0, end);
      colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
      ctx.fillStyle = gradient;
      ctx.fillRect(0, y, w, end - y);
    }
    function glow(x, y, rx, ry, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(rx, ry);
      const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      light.addColorStop(0, color);
      light.addColorStop(1, color.slice(0, 7) + '00');
      ctx.fillStyle = light;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    wash(0, h, dark ? ['#10172e','#202748','#3b4168','#806284','#384367']
      : ['#dce5ff','#eef0ff','#fff3ed','#ffd9ce','#e7deff']);
    if (dark) {
      for (let i = 0; i < w / 4; i++) {
        ctx.fillStyle = 'rgba(230,236,255,' + random() * .65 + ')';
        const size = random() * 1.8;
        ctx.fillRect(random() * w, random() * h * .54, size, size);
      }
    } else {
      glow(w * .34, h * .3, w * .6, h * .58, '#ffffffc2');
      glow(0, h * .5, w * .42, h * .4, '#fcd7e398');
    }
    glow(sunX, sunY, .36 * w, .35 * h, dark ? '#cbbaff40' : '#ffbd9470');
    glow(sunX, sunY, 142 * unit, 142 * unit, dark ? '#dae4ff33' : '#fffee1');
    ctx.fillStyle = dark ? '#fff6e0' : '#fffefa';
    ctx.beginPath();
    ctx.arc(sunX, sunY, Math.max(16, 32 * unit), 0, Math.PI * 2);
    ctx.fill();

    // Fine wind-swept clouds over the warm band of sky.
    for (let i = 0; i < 24; i++) {
      const x = random() * w, y = (.38 + random() * .3) * h;
      for (let j = 0; j < 9; j++) {
        glow(x + (random() - .5) * w * .22, y + random() * 13, random() * .13 * w + 10,
          1 + random() * 3, dark ? '#ffc4da09' : '#ffffff44');
      }
    }

    // Ridge profiles are in viewport percentages. Add finer detail at each octave.
    const ridges = [
      [41,44,43,40,36,35,38,37,35,34,31,33,32,36,39,40,38,42,44,46,45],
      [40,39,37,35,34,30,31,32,31,27,26,26,30,33,34,32,34,37,40,39,42],
      [33,34,31,28,25,27,24,25,24,21,21,25,24,26,26,30,31,32,33,36,38],
      [31,29,26,25,22,21,19,19,20,19,18,19,20,21,22,24,23,26,28,31,30],
      [26,25,22,21,20,18,18,18,18,18,18,18,18,18,18,18,19,20,22,23,26]
    ];
    const shades = dark ? ['#505079','#41446e','#30385e','#242e51','#1b2443']
      : ['#d6c8ea','#b9bbe8','#98a6dc','#7f8dcc','#6579b8'];
    ridges.forEach((points, layer) => {
      ctx.beginPath();
      ctx.moveTo(0, horizon);
      let noise = 0;
      for (let x = 0; x <= w + 1; x++) {
        const t = Math.min(x / w * 20, 19.999);
        const i = Math.floor(t);
        const depth = points[i] + (points[i + 1] - points[i]) * (t - i) - 18;
        const u = x + layer * 243;
        noise = noise * .78 + (random() - .5) * 1.6;
        const detail = Math.sin(u * .071) * 2 + Math.sin(u * .19) + Math.sin(u * .024) * 4 + noise;
        ctx.lineTo(x, horizon - Math.max(0, depth * h / 100 + detail * Math.min(1, depth / 5)));
      }
      ctx.lineTo(w, horizon);
      ctx.closePath();
      const mist = ctx.createLinearGradient(0, horizon - h * (.28 - .043 * layer), 0, horizon);
      mist.addColorStop(0, shades[layer]);
      mist.addColorStop(1, dark ? '#565879' : '#e5e6ff');
      ctx.fillStyle = mist;
      ctx.fill();
    });

    wash(horizon, h, dark ? ['#555a81','#27345a','#141f40'] : ['#f2eaff','#ced8fc','#9cafe6']);
    glow(sunX, horizon, .17 * w, .17 * h, dark ? '#e4c0ef30' : '#ffe5da');
    for (let i = 0; i < w * 1.8; i++) {
      const t = random(), x = random() * w;
      const light = Math.abs(x - sunX) < w * .048 * random();
      ctx.fillStyle = light ? (dark ? '#fff0ef55' : '#fffdf4ee') : i % 2 ? '#ffffff30' : '#534a9c12';
      ctx.fillRect(x, horizon + t * h * .18, random() * (8 + t * 44), .3 + t * random());
    }
    // Small silhouettes lend scale without taking attention away from the dial.
    ctx.strokeStyle = dark ? '#141b38' : '#666694';
    for (const [x, y, size, angle] of [[.114,.47,7,-.15],[.14,.445,11,.14],[.169,.46,6,.33],[.184,.418,5,-.22]]) {
      ctx.save();
      ctx.translate(compact ? x * .53 * w : x * w, compact ? sunY + (y - .44) * 320 : y * h);
      ctx.rotate(angle);
      ctx.scale(size * Math.max(.55, unit), size * Math.max(.55, unit));
      ctx.lineWidth = .14;
      ctx.beginPath();
      ctx.moveTo(-1,-.44);
      ctx.quadraticCurveTo(-.32,-.42,0,0);
      ctx.quadraticCurveTo(.28,-.46,1,-.6);
      ctx.stroke();
      ctx.restore();
    }
  }

  new ResizeObserver(draw).observe(canvas);
  document.documentElement.addEventListener('themechange', draw);
})();
