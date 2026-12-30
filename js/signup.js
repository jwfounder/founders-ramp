/* Fill /api/lead forms from the current URL (utm_*, ref, page, referrer host). No cookies. */
(function () {
  var UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
  var here;
  try { here = new URL(location.href); } catch (e) { return; }

  function pageName() {
    var p = (here.pathname || "/").replace(/\/+$/, "") || "/";
    if (p === "/") return "home";
    if (p === "/briefing") return "briefing";
    if (p === "/kit") return "kit";
    if (p === "/kit/thanks") return "kit-thanks";
    return p.replace(/^\//, "").replace(/\//g, "-").slice(0, 40);
  }

  function ensure(form, name) {
    if (form.elements[name]) return form.elements[name];
    var i = document.createElement("input");
    i.type = "hidden";
    i.name = name;
    form.appendChild(i);
    return i;
  }

  function fill(form) {
    var sp = here.searchParams;
    UTM.forEach(function (k) {
      var v = sp.get(k);
      if (v) ensure(form, k).value = v.slice(0, 100);
    });
    var rf = (sp.get("ref") || "").toLowerCase();
    if (/^[a-z0-9][a-z0-9_-]{0,39}$/.test(rf)) ensure(form, "ref").value = rf;
    var page = form.elements.page;
    if (page && (!page.value || page.value === "footer")) page.value = pageName();
    try {
      var rh = document.referrer ? new URL(document.referrer).hostname.toLowerCase() : "";
      if (rh && !/(^|\.)foundersramp\.net$/.test(rh)) ensure(form, "rh").value = rh;
    } catch (e) {}
  }

  var forms = document.querySelectorAll('form[action="/api/lead"]');
  for (var i = 0; i < forms.length; i++) fill(forms[i]);

  // Keep tagged-link source on the next internal page so a later footer signup still has it.
  try {
    var carry = UTM.some(function (k) { return here.searchParams.has(k); }) || here.searchParams.has("ref");
    if (carry && document.querySelectorAll) {
      document.querySelectorAll("a[href]").forEach(function (a) {
        var to = new URL(a.getAttribute("href"), here);
        if (to.protocol !== "https:" && to.protocol !== "http:") return;
        if (!/^(www\.)?foundersramp\.net$/.test(to.hostname) || to.pathname.indexOf("/api/") === 0) return;
        UTM.concat(["ref"]).forEach(function (key) {
          if (here.searchParams.has(key) && !to.searchParams.has(key)) to.searchParams.set(key, here.searchParams.get(key));
        });
        a.setAttribute("href", to.pathname + to.search + to.hash);
      });
    }
  } catch (e) {}

  // Put the message straight after the form it belongs to, so it sits in the content column where the form is.
  function placeNote(box, note) {
    var form = box.querySelector("form.nl-form");
    if (form && form.parentNode) form.parentNode.insertBefore(note, form.nextSibling);
    else (box.querySelector(".wrap") || box).appendChild(note);
  }

  var nl = /[?&]nl=([01])/.exec(location.search);
  if (nl) {
    // Briefing has two newsletter forms (section and footer); show the result on the one that was sent.
    var box = (location.hash === "#nl-inline" && document.getElementById("nl-inline")) ||
      (location.hash === "#nl-foot" && document.getElementById("nl-foot")) ||
      document.querySelector("[data-nl-status]") || document.querySelector(".nl-signup") || document.querySelector(".nl-foot");
    if (box) {
      var p = document.createElement("p");
      p.className = "nl-note";
      p.setAttribute("role", "status");
      p.textContent = nl[1] === "1" ? ((location.hash === "#nl-inline" || /^\/briefing\/?$/.test(location.pathname)) ? "Thanks. Check your inbox: confirm your email and the free First-Sales-Hire Kit opens." : "Thanks.") : "That did not go through. Please check your email address and try again, or write to jw@foundersramp.net.";
      placeNote(box, p);
      if (nl[1] === "1") {
        var f = box.querySelector("form");
        if (f) f.hidden = true;
      }
    }
  }

  var kitErr = /[?&]sent=0/.exec(location.search);
  if (kitErr && /^\/kit\/?$/.test(here.pathname)) {
    var kitBox = document.querySelector(".kit-signup");
    if (kitBox) {
      var err = document.createElement("p");
      err.className = "nl-note";
      err.setAttribute("role", "status");
      err.textContent = "That did not go through. Please check your email address and try again, or write to jw@foundersramp.net.";
      placeNote(kitBox, err);
    }
  }
})();
