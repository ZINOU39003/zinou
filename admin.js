(function () {
  "use strict";

  /* =========================================================
     Helpers
     ========================================================= */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const slug = (s) =>
    String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const lines = (s) => String(s || "").split("\n").map((x) => x.trim()).filter(Boolean);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const ytId = (url) => {
    const m = String(url || "").match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/);
    return m ? m[1] : null;
  };
  const MB = 1024 * 1024;

  const view = $("#view");
  const modal = $("#modal");
  const savebar = $("#savebar");
  const saveBtn = $("#saveBtn");

  const LS_KEY = "zinou_admin_github";
  let gh = JSON.parse(localStorage.getItem(LS_KEY) || "null"); // {owner, repo, branch, token}
  let data = window.SITE_DATA ? clone(window.SITE_DATA) : { config: {}, flashes: {}, cars: [] };
  let dirty = false;
  let tab = "cars";
  let uploading = 0;
  const previews = {}; // مسار الملف -> رابط محلي للمعاينة قبل أن ينشره GitHub

  function toast(msg, type = "ok", ms = 3500) {
    const t = document.createElement("div");
    t.className = "toast " + type;
    t.textContent = msg;
    $("#toasts").appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  function markDirty() {
    dirty = true;
    savebar.classList.add("show");
  }

  function currency(n) {
    if (n === "" || n == null) return "السعر عند الطلب";
    return Number(n).toLocaleString("fr-FR").replace(/ | /g, " ") + " " + (data.config.currency || "");
  }

  const mediaSrc = (p) => previews[p] || p;

  /* =========================================================
     GitHub API
     ========================================================= */
  const b64FromUtf8 = (str) => {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const utf8FromB64 = (b64) =>
    new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
  const blobToB64 = (blob) =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(",")[1]);
      r.onerror = rej;
      r.readAsDataURL(blob);
    });

  async function api(path, opts = {}) {
    const r = await fetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}${path}`, {
      ...opts,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${gh.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.headers || {}),
      },
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      const err = new Error(j.message || "error");
      err.status = r.status;
      throw err;
    }
    return r.json();
  }

  async function getFile(path) {
    try {
      return await api(`/contents/${path}?ref=${encodeURIComponent(gh.branch)}`);
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  function putFile(path, b64, message, sha, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("PUT", `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${path}`);
      x.setRequestHeader("Authorization", `Bearer ${gh.token}`);
      x.setRequestHeader("Accept", "application/vnd.github+json");
      x.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
      x.onload = () => {
        let j = {};
        try { j = JSON.parse(x.responseText || "{}"); } catch (_) {}
        if (x.status < 300) resolve(j);
        else {
          const err = new Error(j.message || "HTTP " + x.status);
          err.status = x.status;
          reject(err);
        }
      };
      x.onerror = () => reject(new Error("تعذّر الاتصال بالإنترنت"));
      x.send(JSON.stringify({ message, content: b64, branch: gh.branch, ...(sha ? { sha } : {}) }));
    });
  }

  function ghError(e) {
    if (e.status === 401) return "التوكن غير صحيح أو انتهت صلاحيته";
    if (e.status === 403)
      return /rate limit/i.test(e.message)
        ? "طلبات كثيرة في وقت قصير، انتظر دقيقة ثم أعد المحاولة"
        : `التوكن لا يملك صلاحية الكتابة على هذا المستودع — تأكد أن Contents = Read and write وأن المستودع ${gh ? gh.repo : ""} مختار (${e.message})`;
    if (e.status === 404) return "المستودع غير موجود أو التوكن لا يملك صلاحية عليه";
    if (e.status === 409) return "تعارض في الحفظ، أعد المحاولة";
    if (e.status === 422) return "الملف كبير جداً أو غير مقبول";
    return e.message;
  }

  function parseDataJs(code) {
    const w = {};
    new Function("window", code)(w);
    if (!w.SITE_DATA) throw new Error("ملف data.js غير صالح");
    return w.SITE_DATA;
  }

  function serialize(d) {
    return (
      "/* =========================================================\n" +
      "   بيانات الموقع — يتم تحديث هذا الملف تلقائياً من لوحة الإدارة (admin.html)\n" +
      "   ========================================================= */\n\n" +
      "window.SITE_DATA = " + JSON.stringify(d, null, 2) + ";\n"
    );
  }

  /* =========================================================
     Uploads
     ========================================================= */
  async function compressImage(file, max = 1600) {
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
      return blob && blob.size < file.size ? { blob, ext: "jpg" } : { blob: file, ext: extOf(file) };
    } catch (_) {
      return { blob: file, ext: extOf(file) };
    }
  }
  const extOf = (f) => (f.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");

  function pickFiles(accept, multiple) {
    return new Promise((res) => {
      const i = document.createElement("input");
      i.type = "file";
      i.accept = accept;
      i.multiple = !!multiple;
      i.onchange = () => res([...i.files]);
      i.click();
    });
  }

  function setProg(el, frac, label) {
    if (!el) return;
    el.hidden = frac == null;
    if (frac != null) {
      el.querySelector("i").style.width = Math.round(frac * 100) + "%";
      el.querySelector("span").textContent = label || Math.round(frac * 100) + "%";
    }
  }

  // ترفع ملفاً وترجع مساره داخل الموقع (أو null عند الفشل)
  async function uploadFile(file, folder, baseName, progEl) {
    const isVideo = file.type.startsWith("video/");
    if (isVideo && file.size > 95 * MB) {
      toast(`الفيديو حجمه ${(file.size / MB).toFixed(0)} ميغا — الحد الأقصى 95 ميغا. اضغطه ببرنامج HandBrake أولاً`, "err", 7000);
      return null;
    }
    if (isVideo && file.size > 30 * MB &&
        !confirm(`حجم الفيديو ${(file.size / MB).toFixed(0)} ميغا، سيكون بطيئاً عند الزبائن.\nيُنصح بضغطه أقل من 25 ميغا.\nهل تريد رفعه رغم ذلك؟`))
      return null;

    uploading++;
    try {
      setProg(progEl, 0, "جاري التحضير...");
      let blob = file, ext = extOf(file);
      if (file.type.startsWith("image/") && !/gif|svg/.test(file.type)) ({ blob, ext } = await compressImage(file));
      const path = `${folder}/${slug(baseName) || "file"}-${Date.now().toString(36)}.${ext}`;
      previews[path] = URL.createObjectURL(blob);

      if (!gh) {
        toast(`وضع محلي: انسخ الملف يدوياً إلى ${path}`, "warn", 7000);
        return path;
      }
      const b64 = await blobToB64(blob);
      await putFile(path, b64, `رفع ${path}`, null, (f) => setProg(progEl, f, `جاري الرفع ${Math.round(f * 100)}%`));
      setProg(progEl, 1, "تم الرفع ✓");
      return path;
    } catch (e) {
      toast("فشل الرفع: " + ghError(e), "err", 6000);
      return null;
    } finally {
      uploading--;
      setTimeout(() => setProg(progEl, null), 1200);
    }
  }

  /* =========================================================
     UI building blocks
     ========================================================= */
  const field = (name, label, value, ph = "", cls = "", type = "text", hint = "") =>
    `<label class="fld"><span>${label}</span><input type="${type}" name="${name}" value="${esc(value)}" placeholder="${esc(ph)}" class="${cls}" ${type === "number" ? 'inputmode="numeric" min="0"' : ""}>${hint ? `<small>${hint}</small>` : ""}</label>`;
  const area = (name, label, value, rows = 3, ph = "") =>
    `<label class="fld"><span>${label}</span><textarea name="${name}" rows="${rows}" placeholder="${esc(ph)}">${esc(value)}</textarea></label>`;
  const prog = (id) => `<div class="prog" id="${id}" hidden><i></i><span></span></div>`;

  function mediaPreview(url, kind) {
    if (!url) return `<div class="mp-empty">${kind === "video" ? "🎬 لا يوجد فيديو" : "🖼 لا توجد صورة"}</div>`;
    const yt = ytId(url);
    if (yt) return `<img src="https://i.ytimg.com/vi/${yt}/hqdefault.jpg" alt="">`;
    const src = esc(mediaSrc(url));
    return kind === "video"
      ? `<video src="${src}" controls playsinline preload="metadata" onerror="this.outerHTML='<div class=mp-empty>⚠ الملف غير موجود: ${esc(url)}</div>'"></video>`
      : `<img src="${src}" alt="" onerror="this.outerHTML='<div class=mp-empty>⚠ الصورة غير موجودة</div>'">`;
  }

  function openModal(title, html, onSave) {
    modal.innerHTML = `
      <div class="m-backdrop"></div>
      <div class="m-panel">
        <div class="m-head"><h2>${esc(title)}</h2><button class="icon-btn" data-m="close">✕</button></div>
        <div class="m-body">${html}</div>
        <div class="m-foot">
          <button class="btn ghost" data-m="close">إلغاء</button>
          <button class="btn primary" data-m="save">✓ حفظ</button>
        </div>
      </div>`;
    modal.classList.add("open");
    document.body.style.overflow = "hidden";
    const close = () => {
      if (uploading) return toast("انتظر حتى ينتهي الرفع", "warn");
      modal.classList.remove("open");
      modal.innerHTML = "";
      document.body.style.overflow = "";
    };
    $$("[data-m=close]", modal).forEach((b) => (b.onclick = close));
    $(".m-backdrop", modal).onclick = close;
    $("[data-m=save]", modal).onclick = () => {
      if (uploading) return toast("انتظر حتى ينتهي الرفع", "warn");
      if (onSave() !== false) close();
    };
    return $(".m-body", modal);
  }

  const val = (root, name) => {
    const el = root.querySelector(`[name="${name}"]`);
    return el ? el.value.trim() : "";
  };

  /* =========================================================
     Cars
     ========================================================= */
  function renderCars() {
    const cars = data.cars;
    view.innerHTML = `
      <div class="toolbar">
        <h2>السيارات <span class="count">(${cars.length})</span></h2>
        <button class="btn primary" data-act="add-car">+ إضافة سيارة</button>
      </div>
      ${
        cars.length
          ? `<div class="list">${cars
              .map((c, i) => {
                const fl = (c.flashes || []).filter((e) => data.flashes[e.type]);
                return `
              <div class="item">
                <div class="thumb">${c.image ? `<img src="${esc(mediaSrc(c.image))}" alt="">` : "🚗"}</div>
                <div class="info">
                  <div class="sub">${esc(c.brand)}</div>
                  <div class="title">${esc(c.model)} <span class="sub">${esc(c.years || "")}</span></div>
                  <div class="tags">${
                    fl.length
                      ? fl.map((e) => `<span><i class="dot" style="background:${esc(data.flashes[e.type].color)}"></i>${esc(data.flashes[e.type].name)} · ${currency(e.price)}</span>`).join("")
                      : `<span class="warn-tag">⚠ لا يوجد فلاش لهذه السيارة</span>`
                  }</div>
                </div>
                <div class="acts">
                  <button class="icon-btn" title="للأعلى" data-act="car-up" data-i="${i}">▲</button>
                  <button class="icon-btn" title="للأسفل" data-act="car-down" data-i="${i}">▼</button>
                  <button class="icon-btn" title="تعديل" data-act="edit-car" data-i="${i}">✏️</button>
                  <button class="icon-btn danger" title="حذف" data-act="del-car" data-i="${i}">🗑</button>
                </div>
              </div>`;
              })
              .join("")}</div>`
          : `<div class="empty-box">لا توجد سيارات بعد. اضغط "إضافة سيارة"</div>`
      }`;
  }

  function editCar(index) {
    const isNew = index == null;
    const car = isNew ? { id: "", brand: "", model: "", years: "", image: "", flashes: [] } : clone(data.cars[index]);
    const brands = [...new Set(data.cars.map((c) => c.brand).filter(Boolean))];
    const flashKeys = Object.keys(data.flashes);

    const body = openModal(isNew ? "إضافة سيارة" : `تعديل: ${car.brand} ${car.model}`, `
      <div class="fgrid">
        <label class="fld"><span>الماركة *</span><input name="brand" list="brandList" value="${esc(car.brand)}" placeholder="مثال: Volkswagen" class="ltr"></label>
        ${field("model", "الموديل *", car.model, "مثال: Golf 7", "ltr")}
        ${field("years", "السنوات", car.years, "مثال: 2013 - 2020", "ltr")}
      </div>
      <datalist id="brandList">${brands.map((b) => `<option value="${esc(b)}">`).join("")}</datalist>

      <div class="sec">
        <h3>🖼 صورة السيارة</h3>
        <div class="media img" id="imgPrev">${mediaPreview(car.image, "img")}</div>
        ${prog("imgProg")}
        <div class="row">
          <button class="btn" data-x="up-img">⬆ رفع صورة</button>
          <button class="btn ghost danger" data-x="rm-img">إزالة</button>
        </div>
        <div class="hint">يتم تصغير الصورة تلقائياً لتفتح بسرعة. إن لم تضع صورة يظهر رسم سيارة.</div>
      </div>

      <div class="sec">
        <h3>⚡ أنواع الفلاش المتوفرة لهذه السيارة</h3>
        ${
          flashKeys.length
            ? flashKeys
                .map((k) => {
                  const e = (car.flashes || []).find((x) => x.type === k);
                  return `
            <div class="fl-row ${e ? "" : "off"}" data-k="${esc(k)}">
              <label class="chk"><input type="checkbox" ${e ? "checked" : ""}><i class="dot" style="background:${esc(data.flashes[k].color)}"></i>${esc(data.flashes[k].name)}</label>
              <input type="number" name="price" inputmode="numeric" min="0" placeholder="السعر (فارغ = عند الطلب)" value="${e ? esc(e.price) : ""}">
              <input type="number" name="oldPrice" inputmode="numeric" min="0" placeholder="سعر قبل التخفيض (اختياري)" value="${e && e.oldPrice ? esc(e.oldPrice) : ""}">
            </div>`;
                })
                .join("")
            : `<div class="hint">أضف أنواع الفلاش أولاً من تبويب "أنواع الفلاش".</div>`
        }
      </div>
    `, save);

    $$(".fl-row", body).forEach((row) => {
      const cb = $("input[type=checkbox]", row);
      cb.onchange = () => row.classList.toggle("off", !cb.checked);
      $$("input[type=number]", row).forEach((inp) =>
        inp.addEventListener("input", () => {
          if (inp.name === "price" && inp.value) { cb.checked = true; row.classList.remove("off"); }
        })
      );
    });

    $("[data-x=up-img]", body).onclick = async () => {
      const [f] = await pickFiles("image/*");
      if (!f) return;
      const p = await uploadFile(f, "images", `${val(body, "brand")}-${val(body, "model")}`, $("#imgProg", body));
      if (p) { car.image = p; $("#imgPrev", body).innerHTML = mediaPreview(p, "img"); }
    };
    $("[data-x=rm-img]", body).onclick = () => { car.image = ""; $("#imgPrev", body).innerHTML = mediaPreview("", "img"); };

    function save() {
      car.brand = val(body, "brand");
      car.model = val(body, "model");
      car.years = val(body, "years");
      if (!car.brand || !car.model) { toast("اكتب الماركة والموديل", "err"); return false; }

      const old = car.flashes || [];
      const next = [];
      for (const row of $$(".fl-row", body)) {
        if (!$("input[type=checkbox]", row).checked) continue;
        const k = row.dataset.k;
        const price = $("[name=price]", row).value;
        const oldPrice = $("[name=oldPrice]", row).value;
        const e = { ...(old.find((x) => x.type === k) || {}), type: k };
        if (price !== "") e.price = Number(price); else delete e.price; // فارغ = السعر عند الطلب
        if (oldPrice) e.oldPrice = Number(oldPrice); else delete e.oldPrice;
        next.push(e);
      }
      car.flashes = next;

      if (isNew) {
        const base = slug(`${car.brand}-${car.model}`) || "car";
        let id = base, n = 2;
        while (data.cars.some((c) => c.id === id)) id = `${base}-${n++}`;
        car.id = id;
        data.cars.push(car);
      } else data.cars[index] = car;
      markDirty();
      render();
      toast("تم ✓ لا تنسَ الضغط على «حفظ ونشر»");
    }
  }

  /* =========================================================
     Flash types
     ========================================================= */
  function renderFlashes() {
    const keys = Object.keys(data.flashes);
    view.innerHTML = `
      <div class="toolbar">
        <h2>أنواع الفلاش <span class="count">(${keys.length})</span></h2>
        <button class="btn primary" data-act="add-flash">+ نوع جديد</button>
      </div>
      <div class="hint" style="margin-bottom:14px">تكتب الفيديو والمزايا لكل نوع مرة واحدة، ثم تختار في كل سيارة الأنواع المتوفرة لها وسعرها.</div>
      ${
        keys.length
          ? `<div class="list">${keys
              .map((k, i) => {
                const f = data.flashes[k];
                const used = data.cars.filter((c) => (c.flashes || []).some((e) => e.type === k)).length;
                const yt = ytId(f.video);
                const thumb = f.thumb
                  ? `<img src="${esc(mediaSrc(f.thumb))}" alt="">`
                  : yt ? `<img src="https://i.ytimg.com/vi/${yt}/mqdefault.jpg" alt="">`
                  : f.video ? `<video src="${esc(mediaSrc(f.video))}#t=0.5" muted preload="metadata"></video>` : "⚡";
                return `
              <div class="item" style="border-inline-start:4px solid ${esc(f.color)}">
                <div class="thumb">${thumb}</div>
                <div class="info">
                  <div class="title">${esc(f.name)} ${f.badge ? `<span class="sub">· ${esc(f.badge)}</span>` : ""}</div>
                  <div class="sub">${esc(f.short || "")}</div>
                  <div class="tags">
                    <span>${f.video ? "🎬 فيديو" : '<span class="warn-tag">⚠ بدون فيديو</span>'}</span>
                    <span>✅ ${(f.features || []).length} ميزة</span>
                    <span>📱 ${(f.apps || []).length} تطبيق</span>
                    <span>🚗 ${used} سيارة</span>
                  </div>
                </div>
                <div class="acts">
                  <button class="icon-btn" title="للأعلى" data-act="fl-up" data-i="${i}">▲</button>
                  <button class="icon-btn" title="للأسفل" data-act="fl-down" data-i="${i}">▼</button>
                  <button class="icon-btn" title="تعديل" data-act="edit-flash" data-k="${esc(k)}">✏️</button>
                  <button class="icon-btn danger" title="حذف" data-act="del-flash" data-k="${esc(k)}">🗑</button>
                </div>
              </div>`;
              })
              .join("")}</div>`
          : `<div class="empty-box">لا توجد أنواع فلاش بعد</div>`
      }`;
  }

  function editFlash(key) {
    const isNew = key == null;
    const f = isNew
      ? { name: "", badge: "", color: "#22d3ee", thumb: "", video: "", short: "", features: [], apps: [], details: "", duration: "", warranty: "" }
      : clone(data.flashes[key]);
    f.images = f.images || [];

    const body = openModal(isNew ? "نوع فلاش جديد" : `تعديل: ${f.name}`, `
      <div class="fgrid">
        ${field("name", "اسم الفلاش *", f.name, "مثال: فلاش احترافي")}
        ${field("badge", "شارة (اختياري)", f.badge, "مثال: الأكثر طلباً")}
        <label class="fld"><span>اللون</span><input type="color" name="color" value="${esc(f.color || "#22d3ee")}"></label>
      </div>
      ${area("short", "وصف قصير (يظهر تحت الاسم في البطاقة)", f.short, 2, "مثال: كل مزايا الأساسي + تفعيل مزايا مخفية")}

      <div class="sec">
        <h3>🎬 الفيديو</h3>
        <div class="media" id="vPrev">${mediaPreview(f.video, "video")}</div>
        ${prog("vProg")}
        <div class="row">
          <button class="btn" data-x="up-video">⬆ رفع فيديو من الجهاز</button>
          <button class="btn ghost danger" data-x="rm-video">إزالة</button>
        </div>
        ${field("video", "أو الصق رابط يوتيوب", f.video, "https://youtube.com/...", "ltr")}
        <div class="hint">يُفضّل فيديو mp4 أقل من 25 ميغا (720p). الحد الأقصى 95 ميغا.</div>
      </div>

      <div class="sec">
        <h3>🖼 صورة الغلاف <span class="sub">(اختياري — إن لم تضعها تؤخذ لقطة من الفيديو)</span></h3>
        <div class="media img" id="tPrev">${mediaPreview(f.thumb, "img")}</div>
        ${prog("tProg")}
        <div class="row">
          <button class="btn" data-x="up-thumb">⬆ رفع صورة</button>
          <button class="btn ghost danger" data-x="rm-thumb">إزالة</button>
        </div>
      </div>

      <div class="sec">
        <h3>📷 صور إضافية <span class="sub">(تظهر تحت الفيديو)</span></h3>
        <div class="gal" id="gal"></div>
        ${prog("gProg")}
        <button class="btn" data-x="up-gal">+ إضافة صور</button>
      </div>

      ${area("features", "✅ المزايا — اكتب كل ميزة في سطر", (f.features || []).join("\n"), 7, "تحديث نظام الشاشة\nإضافة اللغة العربية\n...")}
      ${area("apps", "📱 التطبيقات — كل تطبيق في سطر", (f.apps || []).join("\n"), 5, "CarPlay\nYouTube\nNetflix")}
      ${area("details", "📝 التفاصيل", f.details, 4)}
      <div class="fgrid">
        ${field("duration", "⏱ مدة التركيب", f.duration, "مثال: 1 ساعة")}
        ${field("warranty", "🛡 الضمان", f.warranty, "مثال: ضمان سنة")}
      </div>
    `, save);

    const vPrev = $("#vPrev", body), tPrev = $("#tPrev", body), videoInput = $("[name=video]", body);
    const setVideo = (p) => { f.video = p; videoInput.value = p; vPrev.innerHTML = mediaPreview(p, "video"); };
    videoInput.addEventListener("change", () => setVideo(videoInput.value.trim()));

    $("[data-x=up-video]", body).onclick = async () => {
      const [file] = await pickFiles("video/mp4,video/webm,video/quicktime,video/*");
      if (!file) return;
      const p = await uploadFile(file, "videos", key || slug(val(body, "name")) || "flash", $("#vProg", body));
      if (p) setVideo(p);
    };
    $("[data-x=rm-video]", body).onclick = () => setVideo("");

    $("[data-x=up-thumb]", body).onclick = async () => {
      const [file] = await pickFiles("image/*");
      if (!file) return;
      const p = await uploadFile(file, "images", (key || "flash") + "-cover", $("#tProg", body));
      if (p) { f.thumb = p; tPrev.innerHTML = mediaPreview(p, "img"); }
    };
    $("[data-x=rm-thumb]", body).onclick = () => { f.thumb = ""; tPrev.innerHTML = mediaPreview("", "img"); };

    const gal = $("#gal", body);
    const renderGal = () => {
      gal.innerHTML = f.images
        .map((p, i) => `<div><img src="${esc(mediaSrc(p))}" alt=""><button data-rm="${i}" title="حذف">✕</button></div>`)
        .join("");
      $$("[data-rm]", gal).forEach((b) => (b.onclick = () => { f.images.splice(+b.dataset.rm, 1); renderGal(); }));
    };
    renderGal();
    $("[data-x=up-gal]", body).onclick = async () => {
      const files = await pickFiles("image/*", true);
      for (const file of files) {
        const p = await uploadFile(file, "images", (key || "flash") + "-img", $("#gProg", body));
        if (p) { f.images.push(p); renderGal(); }
      }
    };

    function save() {
      f.name = val(body, "name");
      if (!f.name) { toast("اكتب اسم الفلاش", "err"); return false; }
      f.badge = val(body, "badge");
      f.color = val(body, "color");
      f.short = val(body, "short");
      f.video = val(body, "video");
      f.features = lines(val(body, "features"));
      f.apps = lines(val(body, "apps"));
      f.details = val(body, "details");
      f.duration = val(body, "duration");
      f.warranty = val(body, "warranty");
      if (!f.images.length) delete f.images;

      let k = key;
      if (isNew) {
        const base = slug(f.name) || "flash";
        let n = Object.keys(data.flashes).length + 1;
        k = base === "flash" ? `flash${n}` : base;
        while (data.flashes[k]) k = `${base}${++n}`;
      }
      data.flashes[k] = f;
      markDirty();
      render();
      toast(isNew ? "تمت الإضافة ✓ الآن اختره في السيارات مع السعر" : "تم ✓ لا تنسَ الضغط على «حفظ ونشر»", "ok", 4500);
    }
  }

  function moveFlash(i, d) {
    const keys = Object.keys(data.flashes);
    const j = i + d;
    if (j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    const next = {};
    keys.forEach((k) => (next[k] = data.flashes[k]));
    data.flashes = next;
    markDirty();
    render();
  }

  /* =========================================================
     Settings
     ========================================================= */
  function renderSettings() {
    const c = data.config;
    view.innerHTML = `
      <div class="card-form" id="cfg">
        <h3>🏪 معلومات المحل</h3>
        <div class="fgrid">
          ${field("shopName", "اسم المحل", c.shopName, "ZINOU")}
          ${field("whatsapp", "رقم واتساب (بالصيغة الدولية)", c.whatsapp, "213697148209", "ltr", "tel", "مثال: 0697148209 ← 213697148209")}
          ${field("currency", "العملة", c.currency, "دج")}
        </div>
        ${field("tagline", "الجملة تحت العنوان", c.tagline, "برمجة وفلاش شاشات السيارات باحترافية")}
        ${field("orderMessage", "بداية رسالة واتساب", c.orderMessage, "السلام عليكم، أريد طلب فلاش")}
      </div>

      <div class="card-form" id="ghForm">
        <h3>🔗 الربط مع GitHub ${gh ? '<span class="sub" style="color:#22c55e">● متصل</span>' : '<span class="sub">● غير متصل</span>'}</h3>
        <div class="hint" style="margin-bottom:12px">
          الربط يجعل زر «حفظ ونشر» يحدّث الموقع مباشرة ويرفع الفيديوهات والصور. يُحفظ على هذا الجهاز فقط.
        </div>
        ${field("repoUrl", "رابط المستودع", gh ? `https://github.com/${gh.owner}/${gh.repo}` : "", "https://github.com/USERNAME/REPO", "ltr")}
        <div class="fgrid">
          ${field("token", "التوكن (Token)", gh ? gh.token : "", "github_pat_...", "ltr", "password")}
          ${field("branch", "الفرع", gh ? gh.branch : "main", "main", "ltr")}
        </div>
        <div class="row">
          <button class="btn primary" data-act="gh-connect">${gh ? "تحديث الربط" : "🔗 ربط"}</button>
          ${gh ? `<button class="btn ghost" data-act="gh-reload">⟳ تحميل آخر نسخة</button><button class="btn ghost danger" data-act="gh-logout">قطع الربط</button>` : ""}
        </div>
        <details class="hint">
          <summary style="cursor:pointer;font-weight:700">كيف أحصل على التوكن؟</summary>
          <ol>
            <li>افتح <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a></li>
            <li><b>Token name</b>: اكتب مثلاً <code>admin</code>، و <b>Expiration</b>: اختر مدة طويلة (مثلاً سنة)</li>
            <li><b>Repository access</b>: اختر <b>Only select repositories</b> ثم اختر مستودع الموقع</li>
            <li><b>Permissions ← Repository permissions ← Contents</b>: اختر <b>Read and write</b></li>
            <li>اضغط <b>Generate token</b>، انسخه والصقه هنا</li>
          </ol>
          لا تعطِ التوكن لأي شخص؛ من يملكه يستطيع تعديل موقعك.
        </details>
      </div>

      <div class="card-form">
        <h3>💾 نسخة احتياطية</h3>
        <div class="row">
          <button class="btn" data-act="download">⬇ تحميل data.js</button>
        </div>
      </div>
    `;
    $$("#cfg input", view).forEach((inp) =>
      inp.addEventListener("input", () => {
        let v = inp.value.trim();
        if (inp.name === "whatsapp") v = v.replace(/[^\d]/g, "").replace(/^0/, "213");
        data.config[inp.name] = v;
        markDirty();
      })
    );
  }

  async function ghConnect() {
    const f = $("#ghForm");
    const m = val(f, "repoUrl").match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
    const token = val(f, "token");
    const branch = val(f, "branch") || "main";
    if (!m) return toast("اكتب رابط المستودع بشكل صحيح", "err");
    if (!token) return toast("الصق التوكن", "err");
    const prev = gh;
    gh = { owner: m[1], repo: m[2].replace(/\.git$/, ""), branch, token };
    try {
      const repo = await api("");
      if (repo.permissions && !repo.permissions.push) throw Object.assign(new Error(), { status: 403 });
      localStorage.setItem(LS_KEY, JSON.stringify(gh));
      toast("تم الربط ✓");
      if (!dirty || confirm("تحميل آخر نسخة من GitHub؟ (ستضيع التغييرات غير المحفوظة)")) await loadFromGitHub();
      updateConn();
      render();
    } catch (e) {
      gh = prev;
      toast("فشل الربط: " + ghError(e), "err", 6000);
    }
  }

  async function loadFromGitHub() {
    const file = await getFile("data.js");
    if (!file) { toast("لا يوجد data.js في المستودع بعد، سيتم إنشاؤه عند الحفظ", "warn"); return; }
    data = parseDataJs(utf8FromB64(file.content));
    dirty = false;
    savebar.classList.remove("show");
  }

  /* =========================================================
     Save
     ========================================================= */
  function download(name, text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function save() {
    if (uploading) return toast("انتظر حتى ينتهي الرفع", "warn");
    const text = serialize(data);
    if (!gh) {
      download("data.js", text);
      toast("غير متصل بـ GitHub: تم تحميل data.js — ضعه مكان القديم في مجلد الموقع", "warn", 7000);
      return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = "جاري النشر...";
    try {
      const cur = await getFile("data.js");
      await putFile("data.js", b64FromUtf8(text), "تحديث البيانات من لوحة الإدارة", cur && cur.sha);
      dirty = false;
      savebar.classList.remove("show");
      toast("تم النشر ✓ سيظهر في الموقع خلال 1-2 دقيقة", "ok", 6000);
    } catch (e) {
      toast("فشل الحفظ: " + ghError(e), "err", 7000);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "💾 حفظ ونشر";
    }
  }

  /* =========================================================
     Router / events
     ========================================================= */
  function render() {
    $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    if (tab === "cars") renderCars();
    else if (tab === "flashes") renderFlashes();
    else renderSettings();
  }

  function updateConn() {
    $("#conn").textContent = gh ? `● ${gh.owner}/${gh.repo}` : "● غير متصل بـ GitHub";
    $("#conn").style.color = gh ? "#22c55e" : "#f59e0b";
  }

  $$(".tabs button").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; render(); }));
  saveBtn.onclick = save;

  view.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const i = +b.dataset.i, k = b.dataset.k;
    switch (b.dataset.act) {
      case "add-car": return editCar(null);
      case "edit-car": return editCar(i);
      case "del-car": {
        const c = data.cars[i];
        if (!confirm(`حذف ${c.brand} ${c.model}؟`)) return;
        data.cars.splice(i, 1);
        markDirty(); return render();
      }
      case "car-up":
      case "car-down": {
        const j = i + (b.dataset.act === "car-up" ? -1 : 1);
        if (j < 0 || j >= data.cars.length) return;
        [data.cars[i], data.cars[j]] = [data.cars[j], data.cars[i]];
        markDirty(); return render();
      }
      case "add-flash": return editFlash(null);
      case "edit-flash": return editFlash(k);
      case "del-flash": {
        const used = data.cars.filter((c) => (c.flashes || []).some((x) => x.type === k)).length;
        if (!confirm(`حذف "${data.flashes[k].name}"؟${used ? `\nسيُحذف أيضاً من ${used} سيارة.` : ""}`)) return;
        delete data.flashes[k];
        data.cars.forEach((c) => (c.flashes = (c.flashes || []).filter((x) => x.type !== k)));
        markDirty(); return render();
      }
      case "fl-up": return moveFlash(i, -1);
      case "fl-down": return moveFlash(i, 1);
      case "gh-connect": return ghConnect();
      case "gh-reload":
        if (dirty && !confirm("ستضيع التغييرات غير المحفوظة. متابعة؟")) return;
        try { await loadFromGitHub(); toast("تم تحميل آخر نسخة ✓"); render(); }
        catch (err) { toast("فشل التحميل: " + ghError(err), "err"); }
        return;
      case "gh-logout":
        if (!confirm("قطع الربط وحذف التوكن من هذا الجهاز؟")) return;
        localStorage.removeItem(LS_KEY);
        gh = null; updateConn(); return render();
      case "download": return download("data.js", serialize(data));
    }
  });

  window.addEventListener("beforeunload", (e) => {
    if (dirty || uploading) { e.preventDefault(); e.returnValue = ""; }
  });

  /* ---------- init ---------- */
  (async function init() {
    updateConn();
    render();
    if (gh) {
      try {
        await loadFromGitHub();
        render();
      } catch (e) {
        toast("تعذّر تحميل البيانات من GitHub: " + ghError(e), "err", 6000);
      }
    } else {
      setTimeout(() => toast("لنشر التعديلات مباشرة، اربط اللوحة بـ GitHub من تبويب الإعدادات", "warn", 6000), 600);
    }
  })();
})();
