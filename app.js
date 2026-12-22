(() => {
  "use strict";

  // Privacy-friendly, cookie-free counter (Abacus) for Phase 0 validation gate tracking
  const TELEMETRY_NS = "funder990-phase0-2026";
  function pingMetric(key) {
    try {
      fetch("https://abacus.jasoncameron.dev/hit/" + TELEMETRY_NS + "/" + encodeURIComponent(key), {
        method: "GET",
        mode: "cors",
        keepalive: true
      }).catch(() => {});
    } catch (_) {}
  }

  // In-page form backend: FormSubmit (free, no account) delivers submissions to the project mailbox.
  // The request is a real fetch POST (no mail client opened). mailto is only an emergency fallback
  // if the network request fails.
  const FORM_CONFIG = {
    contactEmail: "slavanad@mail.grokbot.com",
    endpoint: "https://formsubmit.co/ajax/slavanad@mail.grokbot.com",
    softTimeoutMs: 15000,
    hardTimeoutMs: 150000
  };

  const PAGE_SIZE = 50;
  let pfAll = [];
  let pfFiltered = [];
  let pfCategories = {};
  let pfPage = 1;
  let govAll = [];
  let govFiltered = [];
  let govPage = 1;
  let govLoaded = false;

  const trackedSearches = new Set();
  let searchDebounce = null;

  const $ = (id) => document.getElementById(id);

  function esc(s) {
    if (s == null) return "";
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtUSD(n) {
    if (n == null || isNaN(n)) return "—";
    if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return "$" + (n / 1e6).toFixed(1) + "M";
    return "$" + Number(n).toLocaleString("en-US");
  }

  function fmtUSDExact(n) {
    if (n == null || isNaN(n)) return "—";
    return "$" + Number(n).toLocaleString("en-US");
  }

  function unsBadge(uns) {
    if (uns === 1) return '<span class="badge badge-open">Accepts Applications</span>';
    if (uns === 0) return '<span class="badge badge-closed">Preselected Only</span>';
    return '<span class="badge badge-closed">Policy Unspecified</span>';
  }

  function daysUntil(isoDate) {
    if (!isoDate) return null;
    const t = Date.parse(isoDate + "T23:59:59Z");
    if (isNaN(t)) return null;
    return Math.ceil((t - Date.now()) / 86400000);
  }

  function trackUniqueSearch(sig) {
    if (!sig || trackedSearches.has(sig)) return;
    trackedSearches.add(sig);
    pingMetric("unique_searches");
  }

  // ---- TAB SWITCHING ----
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => {
        const active = b.dataset.tab === target;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      $("panel-pf").hidden = target !== "pf";
      $("panel-gov").hidden = target !== "gov";
      if (target === "gov") {
        pingMetric("grants_tab_views");
        if (!govLoaded) loadGrantsGov();
      }
    });
  });

  // ---- PRIVATE FOUNDATIONS ----
  async function loadFoundations() {
    try {
      const res = await fetch("./data/foundations.json");
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      pfCategories = data.categories || {};
      pfAll = (data.foundations || []).map((f) => {
        const gText = (f.g || []).map((g) => g[0] + " " + g[1] + " " + g[3]).join(" ");
        const catName = pfCategories[f.cat] || "";
        f._q = (
          (f.n || "") + " " + (f.c || "") + " " + (f.s || "") + " " +
          (f.ein || "") + " " + (f.nt || "") + " " + catName + " " + gText
        ).toLowerCase();
        return f;
      });

      $("stat-foundations").textContent = (data.count || pfAll.length).toLocaleString("en-US");
      $("pill-pf").textContent = (data.count || pfAll.length).toLocaleString("en-US");
      $("stat-states").textContent = String(data.states_count || 51);
      $("stat-grants").textContent = (data.total_grants_parsed || 0).toLocaleString("en-US");
      $("stat-dollars").textContent = fmtUSD(data.total_dollars || 0);

      populatePfFilters();
      applyPfFilters(false);
    } catch (err) {
      $("pf-list").innerHTML = '<div class="loading-box">Failed to load foundations dataset (' + esc(err.message) + '). Please reload the page.</div>';
    }
  }

  function populatePfFilters() {
    const stateCounts = {};
    const catCounts = {};
    for (const f of pfAll) {
      stateCounts[f.s] = (stateCounts[f.s] || 0) + 1;
      catCounts[f.cat] = (catCounts[f.cat] || 0) + 1;
    }
    const stSel = $("pf-state");
    Object.keys(stateCounts).sort().forEach((st) => {
      const opt = document.createElement("option");
      opt.value = st;
      opt.textContent = st + " (" + stateCounts[st] + ")";
      stSel.appendChild(opt);
    });

    const catSel = $("pf-cat");
    Object.keys(catCounts)
      .sort((a, b) => (pfCategories[a] || a).localeCompare(pfCategories[b] || b))
      .forEach((c) => {
        const opt = document.createElement("option");
        opt.value = c;
        opt.textContent = (pfCategories[c] || c) + " (" + catCounts[c] + ")";
        catSel.appendChild(opt);
      });
  }

  function applyPfFilters(userTriggered) {
    const q = $("pf-search").value.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const st = $("pf-state").value;
    const cat = $("pf-cat").value;
    const size = $("pf-size").value;
    const uns = $("pf-uns").value;
    const sort = $("pf-sort").value;

    pfFiltered = pfAll.filter((f) => {
      if (st && f.s !== st) return false;
      if (cat && f.cat !== cat) return false;
      if (uns !== "" && String(f.uns) !== uns) return false;
      if (size) {
        const m = f.med || 0;
        if (size === "lt5k" && m >= 5000) return false;
        if (size === "5k-25k" && (m < 5000 || m >= 25000)) return false;
        if (size === "25k-100k" && (m < 25000 || m >= 100000)) return false;
        if (size === "100k+" && m < 100000) return false;
      }
      if (tokens.length) {
        for (const tok of tokens) {
          if (!f._q.includes(tok)) return false;
        }
      }
      return true;
    });

    pfFiltered.sort((a, b) => {
      if (sort === "med_desc") return (b.med || 0) - (a.med || 0);
      if (sort === "med_asc") return (a.med || 0) - (b.med || 0);
      if (sort === "cnt_desc") return (b.cnt || 0) - (a.cnt || 0);
      if (sort === "name_asc") return (a.n || "").localeCompare(b.n || "");
      return (b.tot || 0) - (a.tot || 0);
    });

    pfPage = 1;
    renderPfList();

    if (userTriggered && (q || st || cat || size || uns !== "")) {
      const sig = ["pf", q, st, cat, size, uns].join("|");
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => trackUniqueSearch(sig), 700);
    }
  }

  function renderPfList() {
    const total = pfFiltered.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (pfPage > totalPages) pfPage = totalPages;
    const start = (pfPage - 1) * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);
    const slice = pfFiltered.slice(start, end);

    $("pf-count").textContent = total
      ? "Showing " + (start + 1).toLocaleString() + "–" + end.toLocaleString() + " of " + total.toLocaleString() + " matching foundations"
      : "No foundations match your current filters.";

    if (!slice.length) {
      $("pf-list").innerHTML = '<div class="loading-box">No matching foundations found. Try broadening your search keywords or clearing a filter.</div>';
      $("pf-pagination").hidden = true;
      return;
    }

    const html = slice.map((f, idx) => {
      const catLabel = pfCategories[f.cat] || "General";
      const topG = (f.g && f.g[0]) ? f.g[0] : null;
      const sampleHtml = topG
        ? '<div class="f-sample"><div>Sample grant: <strong>' + esc(topG[0]) + '</strong> (' + esc(topG[1] || "US") + ') — ' + fmtUSDExact(topG[2]) + (topG[3] ? ' · ' + esc(topG[3]) : '') + '</div><div style="color:#1e3a8a;font-weight:600;white-space:nowrap;">Inspect details →</div></div>'
        : "";
      return (
        '<article class="f-card" data-idx="' + (start + idx) + '" tabindex="0">' +
          '<div class="f-card-top">' +
            '<div class="f-card-main">' +
              '<h3 class="f-name">' + esc(f.n) + '</h3>' +
              '<div class="f-meta">' +
                '<span>' + esc(f.c ? f.c + ", " + f.s : f.s) + '</span>' +
                '<span class="mono">EIN ' + esc(f.ein) + '</span>' +
                '<span>TY ' + esc(f.yr) + '</span>' +
                '<span class="badge badge-cat">' + esc(catLabel) + '</span>' +
                unsBadge(f.uns) +
              '</div>' +
            '</div>' +
            '<div class="f-metrics">' +
              '<div class="f-metric"><div class="f-metric-val">' + fmtUSD(f.tot) + '</div><div class="f-metric-lbl">Total Paid</div></div>' +
              '<div class="f-metric"><div class="f-metric-val">' + fmtUSDExact(f.med) + '</div><div class="f-metric-lbl">Median Grant</div></div>' +
              '<div class="f-metric"><div class="f-metric-val">' + Number(f.cnt).toLocaleString() + '</div><div class="f-metric-lbl">Grants</div></div>' +
            '</div>' +
          '</div>' +
          sampleHtml +
        '</article>'
      );
    }).join("");

    $("pf-list").innerHTML = html;
    $("pf-list").querySelectorAll(".f-card").forEach((el) => {
      const open = () => openFoundationModal(pfFiltered[Number(el.dataset.idx)]);
      el.addEventListener("click", open);
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
      });
    });

    $("pf-pagination").hidden = totalPages <= 1;
    $("pf-page-info").textContent = "Page " + pfPage + " of " + totalPages;
    $("pf-prev").disabled = pfPage <= 1;
    $("pf-next").disabled = pfPage >= totalPages;
  }

  // ---- FOUNDATION MODAL ----
  function openFoundationModal(f) {
    if (!f) return;
    pingMetric("foundation_opens");
    const einDigits = (f.ein || "").replace(/\D/g, "");
    const catLabel = pfCategories[f.cat] || "General";

    $("modal-title").textContent = f.n;
    $("modal-sub").innerHTML =
      '<span>' + esc(f.c ? f.c + ", " + f.s : f.s) + '</span>' +
      '<span class="mono">EIN ' + esc(f.ein) + '</span>' +
      '<span>Tax Year ' + esc(f.yr) + '</span>' +
      '<span class="badge badge-cat">' + esc(catLabel) + (f.nt ? ' (' + esc(f.nt) + ')' : '') + '</span>' +
      unsBadge(f.uns);

    $("modal-stats").innerHTML = [
      ["Total Grants Paid", fmtUSDExact(f.tot)],
      ["Grants Paid", Number(f.cnt).toLocaleString()],
      ["Median Grant", fmtUSDExact(f.med)],
      ["Min – Max Grant", fmtUSDExact(f.min) + " – " + fmtUSDExact(f.max)],
      ["EOY Assets", f.ast ? fmtUSD(f.ast) : "Not reported"]
    ].map(([k, v]) => '<div class="modal-stat"><div class="modal-stat-v">' + esc(v) + '</div><div class="modal-stat-k">' + esc(k) + '</div></div>').join("");

    if (f.app) {
      $("modal-note").hidden = false;
      $("modal-note").innerHTML = "<strong>Application note from 990-PF:</strong> " + esc(f.app);
    } else {
      $("modal-note").hidden = true;
    }

    const actions = [];
    actions.push('<button type="button" class="btn btn-primary btn-sm" id="btn-copy-brief">Copy Funder Brief</button>');
    if (f.web) {
      actions.push('<a class="btn btn-outline btn-sm" href="' + esc(f.web) + '" target="_blank" rel="noopener noreferrer">Foundation Website ↗</a>');
    }
    if (f.ph) {
      actions.push('<span class="btn btn-outline btn-sm" style="cursor:default;">Tel: ' + esc(f.ph) + '</span>');
    }
    actions.push('<a class="btn btn-outline btn-sm" href="https://projects.propublica.org/nonprofits/organizations/' + esc(einDigits) + '" target="_blank" rel="noopener noreferrer">ProPublica 990 ↗</a>');
    actions.push('<a class="btn btn-outline btn-sm" href="https://apps.irs.gov/app/eos/" target="_blank" rel="noopener noreferrer">IRS TEOS ↗</a>');
    $("modal-actions").innerHTML = actions.join("");

    $("btn-copy-brief").addEventListener("click", () => {
      const lines = [
        f.n + " (EIN " + f.ein + ")",
        "Location: " + (f.c ? f.c + ", " + f.s : f.s) + " | Cause: " + catLabel + (f.nt ? " (" + f.nt + ")" : ""),
        "Tax Year: " + f.yr + " | Total Grants Paid: " + fmtUSDExact(f.tot) + " across " + f.cnt + " grants",
        "Typical Grant: Median " + fmtUSDExact(f.med) + " (Range: " + fmtUSDExact(f.min) + " – " + fmtUSDExact(f.max) + ")",
        "Application Policy: " + (f.uns === 1 ? "Accepts unsolicited / application info listed" : f.uns === 0 ? "Preselected organizations only" : "Unspecified"),
      ];
      if (f.web) lines.push("Website: " + f.web);
      if (f.ph) lines.push("Phone: " + f.ph);
      if (f.app) lines.push("Filing Note: " + f.app);
      lines.push("", "Sample Part XIV Grants:");
      (f.g || []).forEach((g) => {
        lines.push("- " + g[0] + " (" + (g[1] || "US") + "): " + fmtUSDExact(g[2]) + (g[3] ? " — " + g[3] : ""));
      });
      lines.push("", "Source: IRS Form 990-PF via Funder990 (https://slava-nad.github.io/funder990/)");
      navigator.clipboard.writeText(lines.join("\n")).then(() => {
        $("btn-copy-brief").textContent = "Copied Brief ✓";
        setTimeout(() => { $("btn-copy-brief").textContent = "Copy Funder Brief"; }, 2000);
      }).catch(() => {});
    });

    $("modal-grants-body").innerHTML = (f.g || []).map((g) =>
      '<tr>' +
        '<td><strong>' + esc(g[0]) + '</strong></td>' +
        '<td>' + esc(g[1] || "—") + '</td>' +
        '<td class="num">' + fmtUSDExact(g[2]) + '</td>' +
        '<td>' + esc(g[3] || "—") + '</td>' +
      '</tr>'
    ).join("") || '<tr><td colspan="4">No sample grants recorded.</td></tr>';

    $("modal-source-note").textContent = "IRS TEOS Filing Object ID: " + f.oid + " · Showing top " + (f.g ? f.g.length : 0) + " of " + Number(f.cnt).toLocaleString() + " Part XIV grants paid in Tax Year " + f.yr + ".";
    $("modal-backdrop").classList.add("open");
  }

  function closeModal() {
    $("modal-backdrop").classList.remove("open");
  }
  $("modal-close").addEventListener("click", closeModal);
  $("modal-backdrop").addEventListener("click", (e) => { if (e.target === $("modal-backdrop")) closeModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

  // PF Event Listeners
  $("pf-search").addEventListener("input", () => applyPfFilters(true));
  ["pf-state", "pf-cat", "pf-size", "pf-uns", "pf-sort"].forEach((id) => {
    $(id).addEventListener("change", () => applyPfFilters(true));
  });
  $("pf-reset").addEventListener("click", () => {
    $("pf-search").value = "";
    $("pf-state").value = "";
    $("pf-cat").value = "";
    $("pf-size").value = "";
    $("pf-uns").value = "";
    $("pf-sort").value = "tot_desc";
    applyPfFilters(false);
  });
  $("pf-prev").addEventListener("click", () => { if (pfPage > 1) { pfPage--; renderPfList(); window.scrollTo({ top: 320, behavior: "smooth" }); } });
  $("pf-next").addEventListener("click", () => { pfPage++; renderPfList(); window.scrollTo({ top: 320, behavior: "smooth" }); });

  // ---- GRANTS.GOV FEDERAL GRANTS ----
  async function loadGrantsGov() {
    govLoaded = true;
    try {
      const res = await fetch("./data/grants_gov.json");
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      govAll = (data.opportunities || []).map((o) => {
        o._q = ((o.title || "") + " " + (o.agency || "") + " " + (o.num || "") + " " + (o.cfda || []).join(" ")).toLowerCase();
        return o;
      });
      $("stat-fed").textContent = String(govAll.length);
      $("pill-gov").textContent = String(govAll.length);
      if (data.updated_at) {
        $("gov-updated").textContent = "Last synced: " + data.updated_at.slice(0, 10) + " UTC · Source: Grants.gov official Search2 API (nonprofit-eligible).";
      }

      const agencyCounts = {};
      for (const o of govAll) {
        const a = o.agency || "Other";
        agencyCounts[a] = (agencyCounts[a] || 0) + 1;
      }
      const agSel = $("gov-agency");
      Object.keys(agencyCounts).sort().forEach((a) => {
        const opt = document.createElement("option");
        opt.value = a;
        opt.textContent = a + " (" + agencyCounts[a] + ")";
        agSel.appendChild(opt);
      });

      applyGovFilters(false);
    } catch (err) {
      $("gov-tbody").innerHTML = '<tr><td colspan="5" style="text-align:center;padding:32px;color:#b91c1c;">Failed to load Grants.gov feed (' + esc(err.message) + ').</td></tr>';
    }
  }

  function applyGovFilters(userTriggered) {
    const q = $("gov-search").value.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const ag = $("gov-agency").value;
    const sort = $("gov-sort").value;

    govFiltered = govAll.filter((o) => {
      if (ag && (o.agency || "Other") !== ag) return false;
      if (tokens.length) {
        for (const tok of tokens) {
          if (!o._q.includes(tok)) return false;
        }
      }
      return true;
    });

    govFiltered.sort((a, b) => {
      if (sort === "open_desc") return (b.open || "").localeCompare(a.open || "");
      if (sort === "agency_asc") return (a.agency || "").localeCompare(b.agency || "");
      const ac = a.close || "9999-99-99";
      const bc = b.close || "9999-99-99";
      return ac.localeCompare(bc);
    });

    govPage = 1;
    renderGovTable();

    if (userTriggered && (q || ag)) {
      const sig = ["gov", q, ag].join("|");
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => trackUniqueSearch(sig), 700);
    }
  }

  function renderGovTable() {
    const total = govFiltered.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (govPage > totalPages) govPage = totalPages;
    const start = (govPage - 1) * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);
    const slice = govFiltered.slice(start, end);

    $("gov-count").textContent = total
      ? "Showing " + (start + 1) + "–" + end + " of " + total + " open federal opportunities"
      : "No matching federal grant opportunities.";

    if (!slice.length) {
      $("gov-tbody").innerHTML = '<tr><td colspan="5" style="text-align:center;padding:32px;color:#64748b;">No matching Grants.gov opportunities found.</td></tr>';
      $("gov-pagination").hidden = true;
      return;
    }

    $("gov-tbody").innerHTML = slice.map((o) => {
      const dLeft = daysUntil(o.close);
      let closeHtml = o.close ? esc(o.close) : '<span style="color:#64748b;">Rolling / Open</span>';
      if (dLeft !== null && dLeft >= 0 && dLeft <= 30) {
        closeHtml += ' <span class="badge badge-warn">' + dLeft + 'd left</span>';
      }
      const cfdaHtml = (o.cfda && o.cfda.length)
        ? '<div class="mono" style="color:#64748b;margin-top:3px;">ALN/CFDA: ' + esc(o.cfda.join(", ")) + '</div>'
        : "";
      return (
        '<tr>' +
          '<td><strong>' + esc(o.title) + '</strong><div class="mono" style="color:#64748b;margin-top:2px;">' + esc(o.num) + '</div>' + cfdaHtml + '</td>' +
          '<td>' + esc(o.agency) + '</td>' +
          '<td class="mono">' + esc(o.open || "—") + '</td>' +
          '<td class="mono">' + closeHtml + '</td>' +
          '<td><a class="btn btn-outline btn-sm" href="' + esc(o.url) + '" target="_blank" rel="noopener noreferrer">Grants.gov ↗</a></td>' +
        '</tr>'
      );
    }).join("");

    $("gov-pagination").hidden = totalPages <= 1;
    $("gov-page-info").textContent = "Page " + govPage + " of " + totalPages;
    $("gov-prev").disabled = govPage <= 1;
    $("gov-next").disabled = govPage >= totalPages;
  }

  $("gov-search").addEventListener("input", () => applyGovFilters(true));
  $("gov-agency").addEventListener("change", () => applyGovFilters(true));
  $("gov-sort").addEventListener("change", () => applyGovFilters(true));
  $("gov-reset").addEventListener("click", () => {
    $("gov-search").value = "";
    $("gov-agency").value = "";
    $("gov-sort").value = "close_asc";
    applyGovFilters(false);
  });
  $("gov-prev").addEventListener("click", () => { if (govPage > 1) { govPage--; renderGovTable(); } });
  $("gov-next").addEventListener("click", () => { govPage++; renderGovTable(); });

  // ---- WAITLIST & $15/MO PRO RESERVE FORMS ----
  function wireCtaForm(formId, msgId, metricKey, label) {
    const form = $(formId);
    const msg = $(msgId);
    const btn = form.querySelector("button[type=submit]");
    const btnText = btn.textContent;
    let busy = false;

    function okText(type, email) {
      return type === "pro_reserve_15"
        ? "\u2705 Pro $15/mo early-access spot reserved! No charge today \u2014 we will email " + email + " when Funder990 Pro launches."
        : "\u2705 You're on the list! We will email " + email + " with the free weekly alerts digest.";
    }

    function showFallback(payload) {
      const subj = encodeURIComponent("[Funder990] " + label);
      const body = encodeURIComponent(
        "Type: " + payload.type + "\nEmail: " + payload.email + "\nState/Cause Focus: " + (payload.focus || "(not specified)") +
        "\nNote: " + (payload.note || "(none)") + "\nSource: Funder990 Phase 0 Pilot"
      );
      const href = "mailto:" + FORM_CONFIG.contactEmail + "?subject=" + subj + "&body=" + body;
      form.hidden = false;
      msg.className = "cta-msg cta-msg-warn";
      msg.hidden = false;
      msg.dataset.state = "failed";
      msg.innerHTML = "We couldn't reach the form service just now. No worries \u2014 <a href=\"" + href + "\">click here to send it by email instead</a> (" + esc(FORM_CONFIG.contactEmail) + ").";
    }

    function showSuccess(payload, pending) {
      form.hidden = true;
      msg.className = "cta-msg cta-msg-ok";
      msg.hidden = false;
      msg.setAttribute("role", "status");
      msg.textContent = okText(payload.type, payload.email);
      msg.dataset.state = pending ? "accepted-pending" : "delivered";
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      const email = form.elements.email.value.trim();
      if (!email) return;
      if (form.elements._honey && form.elements._honey.value) return;
      const focus = (form.elements.focus.value || "").trim();
      const note = form.elements.note ? (form.elements.note.value || "").trim() : "";
      const type = form.dataset.intent === "reserve_15_pro" ? "pro_reserve_15" : "waitlist";
      const payload = { type, email, focus, note, page: location.href };

      busy = true;
      btn.disabled = true;
      btn.textContent = "Sending\u2026";
      msg.className = "cta-msg";
      msg.hidden = false;
      msg.dataset.state = "sending";
      msg.textContent = "Sending your request\u2026";
      pingMetric(metricKey);

      const body = Object.assign({}, payload, {
        _subject: "[Funder990] " + (type === "pro_reserve_15" ? "PRO RESERVE $15/mo" : "WAITLIST") + " \u2014 " + email,
        _captcha: "false",
        _template: "table",
        _replyto: email
      });

      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      // FormSubmit can be slow under load: after the soft timeout we show the confirmation
      // (request keeps running) and correct it with a fallback if the server later rejects it.
      const soft = setTimeout(() => {
        if (msg.dataset.state === "sending") showSuccess(payload, true);
      }, FORM_CONFIG.softTimeoutMs);
      const hard = setTimeout(() => { if (ctrl) ctrl.abort(); }, FORM_CONFIG.hardTimeoutMs);

      let delivered = false;
      for (let attempt = 0; attempt < 2 && !delivered; attempt++) {
        try {
          const r = await fetch(FORM_CONFIG.endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(body),
            signal: ctrl ? ctrl.signal : undefined
          });
          let data = null;
          try { data = await r.json(); } catch (_) {}
          delivered = !!(r.ok && data && (data.success === true || data.success === "true"));
        } catch (_) {
          delivered = false;
          if (ctrl && ctrl.signal.aborted) break;
        }
      }
      try {
        if (delivered) showSuccess(payload, false);
        else showFallback(payload);
      } finally {
        clearTimeout(soft);
        clearTimeout(hard);
        busy = false;
        btn.disabled = false;
        btn.textContent = btnText;
      }
    });
  }

  wireCtaForm("form-waitlist", "msg-waitlist", "waitlist_submits", "Free Weekly Alerts Waitlist");
  wireCtaForm("form-reserve", "msg-reserve", "reserve_15_submits", "Reserve $15/mo Pro Early Access");

  // Init
  pingMetric("pageviews");
  loadFoundations();
})();
