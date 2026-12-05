(function () {
  const D = window.SITE_DATA;
  const C = D.config;
  const app = document.getElementById("app");

  /* ---------- helpers ---------- */
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hasPrice = (n) => n !== "" && n != null && !isNaN(n);
  const price = (n) => !hasPrice(n) ? "السعر عند الطلب" : Number(n).toLocaleString("fr-FR").replace(/ | /g, " ") + " " + C.currency;
  const waLink = (text) => `https://wa.me/${C.whatsapp}?text=${encodeURIComponent(text)}`;

  function getFlash(car, entry) {
    const base = D.flashes[entry.type] || {};
    return { ...base, ...entry, id: entry.type };
  }

  function youtubeId(url) {
    const m = String(url).match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/);
    return m ? m[1] : null;
  }

  const NO_VIDEO = `<div class="video-ph"><span>⚡</span>الفيديو قريباً</div>`;
  // يستبدل الفيديو بشكل بديل إذا لم يوجد الملف
  const onVideoError = `onerror="this.outerHTML=this.dataset.fb" data-fb='${NO_VIDEO}'`;

  function videoHTML(url, poster) {
    if (!url) return "";
    const yt = youtubeId(url);
    if (yt)
      return `<div class="video"><iframe src="https://www.youtube-nocookie.com/embed/${yt}?rel=0" title="video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen loading="lazy"></iframe></div>`;
    const src = esc(url) + (poster ? "" : "#t=0.1");
    return `<div class="video"><video src="${src}" ${poster ? `poster="${esc(poster)}"` : ""} controls playsinline preload="metadata" ${onVideoError}></video></div>`;
  }

  function thumbHTML(f) {
    if (f.thumb) return `<img src="${esc(f.thumb)}" alt="" loading="lazy">`;
    const yt = youtubeId(f.video);
    if (yt) return `<img src="https://i.ytimg.com/vi/${yt}/hqdefault.jpg" alt="" loading="lazy">`;
    if (f.video) return `<video src="${esc(f.video)}#t=0.5" muted playsinline preload="metadata" ${onVideoError}></video>`;
    return NO_VIDEO;
  }

  // رسم سيارة افتراضي عند عدم وجود صورة
  function carSVG(label, hue) {
    return `
    <svg class="car-svg" viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g${hue}" x1="0" x2="1">
          <stop offset="0" stop-color="hsl(${hue} 80% 60%)"/>
          <stop offset="1" stop-color="hsl(${(hue + 40) % 360} 80% 45%)"/>
        </linearGradient>
      </defs>
      <ellipse cx="200" cy="168" rx="160" ry="10" fill="#000" opacity=".45"/>
      <path d="M40 140 Q42 112 70 106 L120 98 Q150 64 200 60 L260 62 Q300 66 330 100 L355 108 Q372 114 370 140 Z" fill="url(#g${hue})"/>
      <path d="M135 98 Q160 72 200 70 L250 71 Q280 74 302 98 Z" fill="#0b0d12" opacity=".75"/>
      <line x1="215" y1="70" x2="212" y2="98" stroke="url(#g${hue})" stroke-width="5"/>
      <circle cx="110" cy="142" r="26" fill="#111"/><circle cx="110" cy="142" r="12" fill="#666"/>
      <circle cx="300" cy="142" r="26" fill="#111"/><circle cx="300" cy="142" r="12" fill="#666"/>
      <rect x="352" y="114" width="16" height="8" rx="3" fill="#fff8c5"/>
      <rect x="40" y="116" width="12" height="8" rx="3" fill="#ff4d4d"/>
    </svg>`;
  }

  function hueOf(str) {
    let h = 0;
    for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }

  function carImage(car) {
    const svg = carSVG(car.model, hueOf(car.id));
    if (!car.image) return `<div class="car-img">${svg}</div>`;
    return `<div class="car-img${/\.png$/i.test(car.image) ? " contain" : ""}"><img src="${esc(car.image)}" alt="${esc(car.brand + " " + car.model)}" loading="lazy"
      onerror="this.replaceWith(document.createRange().createContextualFragment(this.dataset.fb))" data-fb='${svg.replace(/'/g, "&#39;")}'></div>`;
  }

  /* ---------- views ---------- */
  let searchTerm = "";
  let brandFilter = "";

  function viewHome() {
    const brands = [...new Set(D.cars.map((c) => c.brand))];
    app.innerHTML = `
      <section class="hero fade">
        <h1>اختر <span class="grad">سيارتك</span></h1>
        <p>${esc(C.tagline)}</p>
        <div class="search">
          <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M10 2a8 8 0 0 1 6.3 12.9l5.4 5.4-1.4 1.4-5.4-5.4A8 8 0 1 1 10 2Zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z"/></svg>
          <input id="q" type="search" placeholder="ابحث عن سيارتك... مثال: Golf" value="${esc(searchTerm)}" autocomplete="off" />
        </div>
        <div class="chips">
          <button class="chip ${brandFilter === "" ? "on" : ""}" data-brand="">الكل</button>
          ${brands.map((b) => `<button class="chip ${brandFilter === b ? "on" : ""}" data-brand="${esc(b)}">${esc(b)}</button>`).join("")}
        </div>
      </section>
      <section class="grid cars" id="cars"></section>
    `;
    const renderCars = () => {
      const q = searchTerm.trim().toLowerCase();
      const list = D.cars.filter(
        (c) =>
          (!brandFilter || c.brand === brandFilter) &&
          (!q || `${c.brand} ${c.model} ${c.years}`.toLowerCase().includes(q))
      );
      document.getElementById("cars").innerHTML = list.length
        ? list
            .map((c, i) => {
              const prices = c.flashes.map((f) => f.price).filter(hasPrice);
              const min = prices.length ? Math.min(...prices) : null;
              return `
              <a class="card car-card fade" style="animation-delay:${i * 50}ms" href="#/car/${encodeURIComponent(c.id)}">
                ${carImage(c)}
                <div class="card-body">
                  <div class="car-brand">${esc(c.brand)}</div>
                  <div class="car-model">${esc(c.model)}</div>
                  <div class="car-meta">
                    <span>${esc(c.years || "")}</span>
                    <span class="from">${min == null ? `<b>${price(min)}</b>` : `ابتداءً من <b>${price(min)}</b>`}</span>
                  </div>
                </div>
              </a>`;
            })
            .join("")
        : `<div class="empty">لم نجد سيارتك؟ <a href="${waLink(C.orderMessage + " — سيارتي غير موجودة في القائمة")}" target="_blank" rel="noopener">راسلنا على واتساب</a></div>`;
    };
    renderCars();
    const q = document.getElementById("q");
    q.addEventListener("input", (e) => {
      searchTerm = e.target.value;
      renderCars();
    });
    app.querySelectorAll(".chip").forEach((b) =>
      b.addEventListener("click", () => {
        brandFilter = b.dataset.brand;
        app.querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === b));
        renderCars();
      })
    );
  }

  function viewCar(car) {
    const flashes = car.flashes.map((e) => getFlash(car, e));
    app.innerHTML = `
      <a href="#/" class="back">→ كل السيارات</a>
      <section class="car-hero fade">
        ${carImage(car)}
        <div>
          <div class="car-brand">${esc(car.brand)}</div>
          <h1 class="car-title">${esc(car.model)}</h1>
          <div class="muted">${esc(car.years || "")}</div>
        </div>
      </section>
      <h2 class="section-title">أنواع الفلاش المتوفرة</h2>
      <section class="grid flashes">
        ${flashes
          .map(
            (f, i) => `
          <a class="card flash-card fade" style="--c:${f.color || "#3b82f6"};animation-delay:${i * 70}ms" href="#/car/${encodeURIComponent(car.id)}/${encodeURIComponent(f.id)}">
            ${f.badge ? `<span class="badge">${esc(f.badge)}</span>` : ""}
            <div class="flash-thumb">${thumbHTML(f)}<span class="play">▶</span></div>
            <div class="card-body">
              <div class="flash-name">${esc(f.name)}</div>
              <div class="muted small">${esc(f.short || "")}</div>
              <div class="price-row">
                <span class="price${hasPrice(f.price) ? "" : " ask"}">${price(f.price)}</span>
                ${f.oldPrice ? `<s class="old">${price(f.oldPrice)}</s>` : ""}
              </div>
              <span class="more">التفاصيل والفيديو ←</span>
            </div>
          </a>`
          )
          .join("")}
      </section>
    `;
  }

  function viewFlash(car, f) {
    const msg = `${C.orderMessage}\nالسيارة: ${car.brand} ${car.model}${car.years ? ` (${car.years})` : ""}\nالفلاش: ${f.name}${hasPrice(f.price) ? `\nالسعر: ${price(f.price)}` : ""}`;
    const others = car.flashes.filter((e) => e.type !== f.id).map((e) => getFlash(car, e));
    app.innerHTML = `
      <a href="#/car/${encodeURIComponent(car.id)}" class="back">→ ${esc(car.brand)} ${esc(car.model)}</a>
      <section class="flash-page fade" style="--c:${f.color || "#3b82f6"}">
        <div class="flash-main">
          ${videoHTML(f.video, f.thumb)}
          ${
            f.images && f.images.length
              ? `<div class="gallery">${f.images.map((src) => `<img src="${esc(src)}" alt="" loading="lazy">`).join("")}</div>`
              : ""
          }
          ${
            f.features && f.features.length
              ? `<div class="box"><h3>المزايا</h3><ul class="features">${f.features.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`
              : ""
          }
          ${
            f.apps && f.apps.length
              ? `<div class="box"><h3>التطبيقات</h3><div class="apps">${f.apps.map((x) => `<span>${esc(x)}</span>`).join("")}</div></div>`
              : ""
          }
          ${f.details ? `<div class="box"><h3>التفاصيل</h3><p>${esc(f.details)}</p></div>` : ""}
        </div>

        <aside class="order">
          ${f.badge ? `<span class="badge static">${esc(f.badge)}</span>` : ""}
          <h1>${esc(f.name)}</h1>
          <div class="muted">${esc(car.brand)} ${esc(car.model)}${car.years ? ` · ${esc(car.years)}` : ""}</div>
          <div class="price-row big">
            <span class="price${hasPrice(f.price) ? "" : " ask"}">${price(f.price)}</span>
            ${f.oldPrice ? `<s class="old">${price(f.oldPrice)}</s>` : ""}
          </div>
          <ul class="facts">
            ${f.duration ? `<li><span>⏱</span> مدة التركيب: ${esc(f.duration)}</li>` : ""}
            ${f.warranty ? `<li><span>🛡</span> ${esc(f.warranty)}</li>` : ""}
          </ul>
          <a class="wa-btn" href="${waLink(msg)}" target="_blank" rel="noopener">
            <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm4.5 12.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>
            اطلب هذا الفلاش عبر واتساب
          </a>
          <button class="share-btn" id="share">🔗 مشاركة الرابط</button>
          ${
            others.length
              ? `<div class="others"><div class="muted small">أنواع أخرى لنفس السيارة</div>${others
                  .map(
                    (o) =>
                      `<a href="#/car/${encodeURIComponent(car.id)}/${encodeURIComponent(o.id)}" style="--c:${o.color}"><span>${esc(o.name)}</span><b>${price(o.price)}</b></a>`
                  )
                  .join("")}</div>`
              : ""
          }
        </aside>
      </section>
    `;
    document.getElementById("share").addEventListener("click", async (e) => {
      const url = location.href;
      try {
        if (navigator.share) await navigator.share({ title: f.name, url });
        else {
          await navigator.clipboard.writeText(url);
          e.target.textContent = "✓ تم نسخ الرابط";
        }
      } catch (_) {}
    });
  }

  function notFound() {
    app.innerHTML = `<div class="empty">الصفحة غير موجودة. <a href="#/">العودة للرئيسية</a></div>`;
  }

  /* ---------- router ---------- */
  function route() {
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
    window.scrollTo({ top: 0, behavior: "instant" });
    if (!parts.length) {
      document.title = C.shopName;
      return viewHome();
    }
    if (parts[0] === "car") {
      const car = D.cars.find((c) => c.id === parts[1]);
      if (!car) return notFound();
      if (!parts[2]) {
        document.title = `${car.brand} ${car.model} — ${C.shopName}`;
        return viewCar(car);
      }
      const entry = car.flashes.find((e) => e.type === parts[2]);
      if (!entry) return notFound();
      const f = getFlash(car, entry);
      document.title = `${f.name} — ${car.model} — ${C.shopName}`;
      return viewFlash(car, f);
    }
    notFound();
  }

  /* ---------- init ---------- */
  document.getElementById("shopName").textContent = C.shopName;
  document.getElementById("topWa").href = waLink(C.orderMessage);
  document.getElementById("footerText").textContent = `© ${new Date().getFullYear()} ${C.shopName}`;
  window.addEventListener("hashchange", route);
  route();
})();
