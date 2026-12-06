#!/usr/bin/env python3
"""Dashboard biais macro XAUUSD / EURUSD / DAX + gamma de l'or via les options GLD.

Usage :
    python macro_dashboard.py              # récupère les données et écrit site/index.html
    python macro_dashboard.py --out docs   # autre dossier de sortie
    python macro_dashboard.py --demo       # données d'exemple, sans internet

Sources (gratuites, sans clé) :
    CBOE (options GLD, différé 15 min, open interest de la veille), FRED (taux US, taux réels,
    dollar, VIX, S&P 500 en repli), BCE (taux 10 ans zone euro AAA), CFTC (COT), Yahoo Finance
    via yfinance et Stooq pour les prix.
"""
import argparse, io, json, math, os, random, re, sys
from datetime import datetime, timedelta, timezone

import pandas as pd
import requests

UA = {"User-Agent": "Mozilla/5.0 (macro-dashboard)"}
TIMEOUT = 25
STATUS = []


def log(src, ok, msg=""):
    STATUS.append({"src": src, "ok": bool(ok), "msg": msg})
    print(("OK   " if ok else "ÉCHEC"), src, msg, file=sys.stderr)


def get(url, timeout=TIMEOUT, headers=None, **kw):
    r = requests.get(url, headers={**UA, **(headers or {})}, timeout=timeout, **kw)
    r.raise_for_status()
    return r


# ---------------------------------------------------------------- séries de prix
def from_yf(ticker):
    import yfinance as yf  # optionnel
    df = yf.download(ticker, period="2y", interval="1d", progress=False, auto_adjust=False)
    if df is None or df.empty:
        raise ValueError("vide")
    s = df["Close"]
    if isinstance(s, pd.DataFrame):
        s = s.iloc[:, 0]
    s = s.dropna()
    s.index = pd.to_datetime(s.index).tz_localize(None)
    return s


def from_stooq(sym):
    r = get(f"https://stooq.com/q/d/l/?s={sym}&i=d")
    df = pd.read_csv(io.StringIO(r.text))
    if "Close" not in df:
        raise ValueError("format")
    s = pd.Series(df["Close"].values, index=pd.to_datetime(df["Date"])).dropna()
    return s[s.index >= s.index.max() - pd.Timedelta(days=730)]


def from_fred(sid):
    r = get(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}", timeout=12)
    df = pd.read_csv(io.StringIO(r.text))
    s = pd.to_numeric(df.iloc[:, 1], errors="coerce")
    s.index = pd.to_datetime(df.iloc[:, 0])
    s = s.dropna()
    return s[s.index >= s.index.max() - pd.Timedelta(days=730)]


def from_treasury(kind):
    """Taux 10 ans du Trésor américain (kind='nominal' ou 'real'), en %."""
    typ = "daily_treasury_yield_curve" if kind == "nominal" else "daily_treasury_real_yield_curve"
    parts = []
    y = datetime.now(timezone.utc).year
    for yr in (y - 1, y):
        r = get("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
                f"{yr}/all?type={typ}&field_tdr_date_value={yr}&page&_format=csv")
        df = pd.read_csv(io.StringIO(r.text))
        col = next(c for c in df.columns if c.strip().upper() == "10 YR")
        parts.append(pd.Series(pd.to_numeric(df[col], errors="coerce").values, index=pd.to_datetime(df["Date"], format="%m/%d/%Y")))
    s = pd.concat(parts).dropna().sort_index()
    return s[~s.index.duplicated(keep="last")]


def from_ecb_10y():
    start = (datetime.now(timezone.utc) - timedelta(days=730)).strftime("%Y-%m-%d")
    r = get("https://data-api.ecb.europa.eu/service/data/YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y"
            f"?format=csvdata&startPeriod={start}")
    df = pd.read_csv(io.StringIO(r.text))
    s = pd.Series(pd.to_numeric(df["OBS_VALUE"], errors="coerce").values, index=pd.to_datetime(df["TIME_PERIOD"]))
    return s.dropna().sort_index()


def series(name, tries):
    """tries : liste de (libellé, fonction sans argument). Renvoie la première série valide."""
    errs = []
    for label, fn in tries:
        try:
            s = fn()
            if len(s) > 60:
                log(name, True, label)
                return s.sort_index()
            errs.append(f"{label}: trop court")
        except Exception as e:  # noqa
            errs.append(f"{label}: {type(e).__name__}")
    log(name, False, " ; ".join(errs))
    return None


def h1_bars(name, ticker, dec, offset=0.0):
    """Bougies H1 des 60 derniers jours (Yahoo), en [t_ms, o, h, l, c]."""
    try:
        import yfinance as yf
        df = yf.download(ticker, period="60d", interval="1h", progress=False, auto_adjust=False)
        if df is None or df.empty:
            raise ValueError("vide")
        if isinstance(df.columns, pd.MultiIndex):
            df.columns = df.columns.get_level_values(0)
        df = df.dropna(subset=["Open", "High", "Low", "Close"])
        idx = pd.to_datetime(df.index)
        idx = idx.tz_convert("UTC") if idx.tz is not None else idx.tz_localize("UTC")
        out = [[int(t.timestamp() * 1000)] + [round(float(v) + offset, dec) for v in (r.Open, r.High, r.Low, r.Close)]
               for t, r in zip(idx, df.itertuples())]
        log(f"H1 {name}", True, f"Yahoo {ticker}, {len(out)} bougies")
        return out
    except Exception as e:  # noqa
        log(f"H1 {name}", False, type(e).__name__)
        return None


# ---------------------------------------------------------------- calendrier économique
CURS = {"USD", "EUR", "GBP", "JPY", "CNY", "CHF", "CAD", "AUD"}


def calendar():
    """Annonces de la semaine en cours et de la suivante (flux public Forex Factory)."""
    ev, ok = [], 0
    for wk in ("thisweek", "nextweek"):
        try:
            for e in get(f"https://nfs.faireconomy.media/ff_calendar_{wk}.json", timeout=15).json():
                if e.get("impact") not in ("High", "Medium") or e.get("country") not in CURS:
                    continue
                t = pd.Timestamp(e["date"]).tz_convert("UTC")
                ev.append({"t": int(t.timestamp() * 1000), "cur": e["country"], "imp": e["impact"], "title": e.get("title", ""),
                           "fc": e.get("forecast", ""), "prev": e.get("previous", "")})
            ok += 1
        except Exception as e:  # noqa
            err = type(e).__name__
    ev.sort(key=lambda x: x["t"])
    log("Calendrier économique (Forex Factory)", ok > 0, f"{len(ev)} annonces" if ok else err)
    return ev


# ---------------------------------------------------------------- BTC (Deribit + Yahoo)
def btc_block():
    out = {}
    try:
        rows = get("https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option", timeout=20).json()["result"]
        idx = get("https://www.deribit.com/api/v2/public/get_index_price?index_name=btc_usd", timeout=15).json()["result"]["index_price"]
        out["opts"] = [[r["instrument_name"], round(r.get("open_interest") or 0, 2), round(r.get("mark_iv") or 0, 2), round(r.get("underlying_price") or 0, 1)]
                       for r in rows if (r.get("open_interest") or 0) > 0]
        out["spot"] = float(idx)
        log("Options BTC (Deribit)", True, f"{len(out['opts'])} options")
    except Exception as e:  # noqa
        log("Options BTC (Deribit)", False, type(e).__name__)
    out["h1"] = h1_bars("BTC", "BTC-USD", 0)
    if not out.get("spot") and out["h1"]:
        out["spot"] = out["h1"][-1][4]
    return out


# ---------------------------------------------------------------- COT (CFTC)
def cot(code, dataset, long_key, short_key, label):
    url = (f"https://publicreporting.cftc.gov/resource/{dataset}.json"
           f"?$where=cftc_contract_market_code='{code}'&$order=report_date_as_yyyy_mm_dd DESC&$limit=160")
    try:
        rows = get(url).json()
        if not rows:
            raise ValueError("vide")
        def pick(row, frag):
            for k in row:
                if k.startswith(frag):
                    return float(row[k])
            raise KeyError(frag)
        net = [pick(r, long_key) - pick(r, short_key) for r in rows]
        oi = [float(r.get("open_interest_all", 0) or 0) for r in rows]
        dates = [r["report_date_as_yyyy_mm_dd"][:10] for r in rows]
        lo, hi = min(net), max(net)
        idx = 100 * (net[0] - lo) / (hi - lo) if hi > lo else 50
        d4 = net[0] - net[4] if len(net) > 4 else 0
        log(f"COT {label}", True, dates[0])
        return {"label": label, "date": dates[0], "net": net[0], "idx": idx, "d4": d4,
                "d4pct": 100 * d4 / oi[0] if oi[0] else 0,
                "hist": [[d, n] for d, n in zip(dates[::-1], net[::-1])]}
    except Exception as e:  # noqa
        log(f"COT {label}", False, type(e).__name__)
        return None


# ---------------------------------------------------------------- options GLD (CBOE)
SYM = re.compile(r"^GLD(\d{6})([CP])(\d{8})$")


def gld_chain():
    try:
        return gld_cboe()
    except Exception as e:  # noqa
        err = type(e).__name__
    try:
        g = gld_yahoo()
        log("Options GLD", True, f"Yahoo, {len(g['opts'])} options (CBOE : {err})")
        return g
    except Exception as e:  # noqa
        log("Options GLD", False, f"CBOE : {err} ; Yahoo : {type(e).__name__}")
        return None


def gold_spot():
    """Prix spot de l'or (XAUUSD), et le cours de GLD au même moment pour le ratio de conversion."""
    spot, src = None, None
    for label, fn in [
        ("Swissquote", lambda: (lambda q: (q["bid"] + q["ask"]) / 2)(get("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD", timeout=12).json()[0]["spreadProfilePrices"][0])),
        ("goldprice.org", lambda: float(get("https://data-asg.goldprice.org/dbXRates/USD", timeout=12).json()["items"][0]["xauPrice"])),
        ("Stooq", lambda: float(from_stooq("xauusd").iloc[-1])),
    ]:
        try:
            v = float(fn())
            if v > 100:
                spot, src = v, label
                break
        except Exception:  # noqa
            continue
    gld = None
    try:
        import yfinance as yf
        hh = yf.Ticker("GLD").history(period="5d", interval="1m")
        gld = float(hh["Close"].dropna().iloc[-1])
    except Exception:  # noqa
        pass
    log("Or spot (ratio GLD)", spot is not None, f"{src}, GLD {gld}" if spot else "spot indisponible, conversion via le future GC")
    return spot, src, gld


def gld_yahoo(max_days=120):
    import yfinance as yf
    t = yf.Ticker("GLD")
    h = t.history(period="5d")
    spot = float(h["Close"].dropna().iloc[-1])
    now = datetime.now(timezone.utc)
    out = []
    for ds in t.options:
        exp = datetime.strptime(ds, "%Y-%m-%d").replace(hour=21, tzinfo=timezone.utc)
        if (exp - now).days > max_days:
            break
        ch = t.option_chain(ds)
        for df, typ in ((ch.calls, "C"), (ch.puts, "P")):
            for _, r in df.iterrows():
                oi, iv = float(r.get("openInterest") or 0), float(r.get("impliedVolatility") or 0)
                if oi > 0 and 0.02 < iv < 5 and not math.isnan(oi):
                    out.append([int(exp.timestamp() * 1000), float(r["strike"]), typ, oi, round(iv, 4)])
    if not out:
        raise ValueError("chaîne vide")
    return {"spot": spot, "asof": now.strftime("%Y-%m-%d %H:%M UTC") + " (Yahoo)", "opts": out}


def gld_cboe():
    if True:
        j = get("https://cdn.cboe.com/api/global/delayed_quotes/options/GLD.json",
                headers={"Referer": "https://www.cboe.com/", "Origin": "https://www.cboe.com", "Accept": "application/json"}).json()
        d = j["data"]
        spot = float(d.get("current_price") or d.get("close"))
        out = []
        for o in d["options"]:
            m = SYM.match(o["option"])
            if not m:
                continue
            oi = float(o.get("open_interest") or 0)
            iv = float(o.get("iv") or 0)
            if oi <= 0 or not (0 < iv < 5):
                continue
            exp = datetime.strptime(m.group(1), "%y%m%d").replace(hour=21, tzinfo=timezone.utc)
            out.append([int(exp.timestamp() * 1000), int(m.group(3)) / 1000, m.group(2), oi, round(iv, 4)])
        if not out:
            raise ValueError("chaîne vide")
        log("Options GLD", True, f"CBOE, {len(out)} options")
        return {"spot": spot, "asof": j.get("timestamp") or d.get("last_trade_time") or "", "opts": out}


# ---------------------------------------------------------------- calculs
def fr(x, d=1, sign=False):
    s = f"{x:+,.{d}f}" if sign else f"{x:,.{d}f}"
    return s.replace(",", " ").replace(".", ",").replace("-", "−")


def sc(v, th):
    return -2 if v < th[0] else -1 if v < th[1] else 0 if v < th[2] else 1 if v < th[3] else 2


def chg(s, n=21, pct=True):
    if s is None or len(s) <= n:
        return None
    a, b = float(s.iloc[-1]), float(s.iloc[-1 - n])
    return (a / b - 1) * 100 if pct else a - b


def trend_signal(s):
    p, m50, m200 = float(s.iloc[-1]), float(s.tail(50).mean()), float(s.tail(200).mean())
    sc_ = (1 if p > m50 else -1) + (1 if p > m200 else -1)
    r = {2: "Au-dessus des moyennes 50 et 200 jours : tendance haussière",
         -2: "Sous les moyennes 50 et 200 jours : tendance baissière"}.get(sc_, "Entre ses moyennes : tendance indécise")
    return {"n": "Tendance (prix vs MM50 / MM200)", "v": f"{fr((p/m50-1)*100,1,True)} % / {fr((p/m200-1)*100,1,True)} %", "s": sc_, "r": r}


def cot_signal(c, name):
    if not c:
        return None
    s = (1 if c["d4"] > 0 else -1 if c["d4"] < 0 else 0)
    note = "achats nets sur 4 semaines" if c["d4"] > 0 else "ventes nettes sur 4 semaines"
    if c["idx"] > 85:
        s -= 1; note += ", position déjà très chargée à l'achat (risque de débouclage)"
    elif c["idx"] < 15:
        s += 1; note += ", position très chargée à la vente (potentiel de rachat)"
    return {"n": f"COT {name} ({c['date']})", "v": f"indice {fr(c['idx'],0)} / 100, {fr(c['d4pct'],1,True)} % de l'OI",
            "s": max(-2, min(2, s)), "r": note[0].upper() + note[1:]}


def asset_block(name, s, dec, signals, cotd):
    tail = s.tail(260)
    return {
        "name": name, "dec": dec, "price": float(s.iloc[-1]), "date": s.index[-1].strftime("%Y-%m-%d"),
        "ch1d": chg(s, 1), "ch1m": chg(s, 21),
        "series": [[d.strftime("%Y-%m-%d"), round(float(v), 5)] for d, v in tail.items()],
        "ma50": [round(float(v), 5) if not math.isnan(v) else None for v in s.rolling(50).mean().tail(260)],
        "ma200": [round(float(v), 5) if not math.isnan(v) else None for v in s.rolling(200).mean().tail(260)],
        "signals": [x for x in signals if x], "cot": cotd,
    }


def build_live():
    S = {
        "xau": series("Or XAUUSD", [("Stooq xauusd", lambda: from_stooq("xauusd")), ("Yahoo GC=F", lambda: from_yf("GC=F"))]),
        "eur": series("EURUSD", [("Yahoo EURUSD=X", lambda: from_yf("EURUSD=X")), ("Stooq eurusd", lambda: from_stooq("eurusd")), ("FRED DEXUSEU", lambda: from_fred("DEXUSEU"))]),
        "dax": series("DAX", [("Yahoo ^GDAXI", lambda: from_yf("^GDAXI")), ("Stooq ^dax", lambda: from_stooq("^dax"))]),
        "dxy": series("Dollar", [("Yahoo DX-Y.NYB", lambda: from_yf("DX-Y.NYB")), ("FRED DTWEXBGS (dollar large)", lambda: from_fred("DTWEXBGS"))]),
        "vix": series("VIX", [("FRED VIXCLS", lambda: from_fred("VIXCLS")), ("Yahoo ^VIX", lambda: from_yf("^VIX"))]),
        "spx": series("S&P 500", [("Yahoo ^GSPC", lambda: from_yf("^GSPC")), ("FRED SP500", lambda: from_fred("SP500"))]),
        "us10": series("Taux US 10 ans", [("Trésor US", lambda: from_treasury("nominal")), ("FRED DGS10", lambda: from_fred("DGS10"))]),
        "real": series("Taux réel US 10 ans", [("Trésor US", lambda: from_treasury("real")), ("FRED DFII10", lambda: from_fred("DFII10"))]),
        "ea10": series("Taux 10 ans zone euro AAA", [("BCE", from_ecb_10y)]),
    }
    C = {
        "gold": cot("088691", "72hh-3qpy", "m_money_positions_long", "m_money_positions_short", "Or (gérants)"),
        "eur": cot("099741", "gpe5-46if", "lev_money_positions_long", "lev_money_positions_short", "Euro FX (fonds à levier)"),
    }
    G = gld_chain()
    sp = None
    if G:
        sp, src, gnow = gold_spot()
        if sp:
            G.update({"xau_spot": sp, "spot_src": src, "gld_now": gnow or G["spot"]})
    off = 0.0
    if sp and S.get("xau") is not None:
        off = sp - float(S["xau"].iloc[-1])  # écart spot / future GC, appliqué aux bougies H1 du future
    H = {"xau": h1_bars("Or", "GC=F", 2, off), "eur": h1_bars("EURUSD", "EURUSD=X", 5), "dax": h1_bars("DAX", "^GDAXI", 1)}
    out = assemble(S, C, G)
    for k, v in H.items():
        if v and k in out["assets"]:
            out["assets"][k]["h1"] = v
            if k == "xau" and off:
                out["assets"][k]["h1_note"] = f"bougies du future GC décalées de {fr(off, 2, True)} $ pour coller au spot"
    out["calendar"] = calendar()
    out["btc"] = btc_block()
    out["status"] = STATUS
    return out


def assemble(S, C, G):
    def sig(key, n, unit, fn, pct=True, days=21, mult=1):
        s = S.get(key)
        d = chg(s, days, pct)
        if d is None:
            return None
        d *= mult
        sc_, r = fn(d)
        return {"n": n, "v": f"{fr(float(s.iloc[-1]), 2)} ({fr(d, 1 if pct else 0, True)}{unit} sur 1 mois)", "s": sc_, "r": r}

    real = lambda: sig("real", "Taux réel US 10 ans", " pb", lambda d: (-sc(d, [-25, -8, 8, 25]), "En baisse : soutien pour l'or" if d < -8 else "En hausse : vent contraire pour l'or" if d > 8 else "Stable"), pct=False, mult=100)
    dxy = lambda: sig("dxy", "Dollar", " %", lambda d: (-sc(d, [-2, -0.5, 0.5, 2]), "Dollar en baisse : favorable" if d < -0.5 else "Dollar en hausse : défavorable" if d > 0.5 else "Dollar stable"))
    vix_gold = lambda: sig("vix", "VIX (aversion au risque)", " pts", lambda d: (1 if d > 2 else -1 if d < -2 else 0, "Stress en hausse : demande de refuge" if d > 2 else "Stress en baisse : moins de demande de refuge" if d < -2 else "Stable"), pct=False)
    vix_dax = lambda: sig("vix", "VIX (aversion au risque)", " pts", lambda d: (-sc(d, [-6, -2, 2, 6]), "Stress en hausse : défavorable aux actions" if d > 2 else "Stress en baisse : favorable aux actions" if d < -2 else "Stable"), pct=False)
    spx_eur = lambda: sig("spx", "S&P 500 (appétit pour le risque)", " %", lambda d: (max(-1, min(1, sc(d, [-5, -2, 2, 5]))), "Risk-on : léger soutien à l'euro" if d > 2 else "Risk-off : léger soutien au dollar" if d < -2 else "Neutre"))
    spx_dax = lambda: sig("spx", "S&P 500 (appétit pour le risque)", " %", lambda d: (sc(d, [-5, -2, 2, 5]), "Wall Street en hausse : entraîne le DAX" if d > 2 else "Wall Street en baisse : pèse sur le DAX" if d < -2 else "Neutre"))
    ea_dax = lambda: sig("ea10", "Taux 10 ans zone euro", " pb", lambda d: (max(-1, min(1, -sc(d, [-30, -10, 10, 30]))), "Taux en hausse : pèsent sur les valorisations" if d > 10 else "Taux en baisse : soutien" if d < -10 else "Stables"), pct=False, mult=100)
    eur_dax = lambda: sig("eur", "EURUSD (exportateurs)", " %", lambda d: (-1 if d > 2 else 1 if d < -2 else 0, "Euro fort : pénalise les exportateurs" if d > 2 else "Euro faible : soutien aux exportateurs" if d < -2 else "Neutre"))

    def spread():
        a, b = S.get("us10"), S.get("ea10")
        if a is None or b is None:
            return None
        sp = (a - b.reindex(a.index, method="ffill")).dropna()
        d = chg(sp, 21, False)
        if d is None:
            return None
        d *= 100
        return {"n": "Écart de taux 10 ans US − zone euro", "v": f"{fr(float(sp.iloc[-1]), 2)} pt ({fr(d, 0, True)} pb sur 1 mois)", "s": -sc(d, [-25, -8, 8, 25]),
                "r": "L'écart se resserre : favorable à l'euro" if d < -8 else "L'écart s'élargit : favorable au dollar" if d > 8 else "Écart stable"}

    A = {}
    if S.get("xau") is not None:
        A["xau"] = asset_block("Or (XAUUSD)", S["xau"], 2, [trend_signal(S["xau"]), real(), dxy(), vix_gold(), cot_signal(C.get("gold"), "or")], C.get("gold"))
    if S.get("eur") is not None:
        A["eur"] = asset_block("EUR/USD", S["eur"], 5, [trend_signal(S["eur"]), spread(), spx_eur(), cot_signal(C.get("eur"), "euro")], C.get("eur"))
    if S.get("dax") is not None:
        A["dax"] = asset_block("DAX 40", S["dax"], 0, [trend_signal(S["dax"]), spx_dax(), vix_dax(), ea_dax(), eur_dax()], None)

    macro = []
    for key, n, unit, pct, mult in [("dxy", "Dollar", " %", True, 1), ("us10", "Taux US 10 ans", " pb", False, 100), ("real", "Taux réel US 10 ans", " pb", False, 100),
                                    ("ea10", "Taux 10 ans zone euro", " pb", False, 100), ("vix", "VIX", " pts", False, 1), ("spx", "S&P 500", " %", True, 1)]:
        s = S.get(key)
        if s is not None:
            d = chg(s, 21, pct) * mult
            macro.append({"n": n, "v": fr(float(s.iloc[-1]), 2), "ch": f"{fr(d, 1 if pct or unit==' pts' else 0, True)}{unit} sur 1 mois"})

    gld = None
    if G:
        xau = A.get("xau", {}).get("price")
        if G.get("xau_spot"):
            gld = {**G, "ratio": G["xau_spot"] / G["gld_now"], "ratio_src": f"or spot {G['spot_src']} / GLD"}
            A["xau"]["price"] = G["xau_spot"]
            A["xau"]["price_src"] = f"spot ({G['spot_src']})"
        else:
            gld = {**G, "ratio": (xau / G["spot"]) if xau else None, "ratio_src": "future GC / GLD (légère prime sur le spot)"}
    return {"generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "status": STATUS, "macro": macro, "assets": A, "gld": gld}


# ---------------------------------------------------------------- démo hors ligne
def build_demo():
    random.seed(3)
    idx = pd.bdate_range(end=datetime.now(), periods=520)

    def walk(p0, vol, drift=0.0):
        v, out = p0, []
        for _ in idx:
            v *= math.exp(random.gauss(drift, vol)); out.append(v)
        return pd.Series(out, index=idx)

    def lvl(p0, vol):
        v, out = p0, []
        for _ in idx:
            v += random.gauss(0, vol); out.append(v)
        return pd.Series(out, index=idx)

    S = {"xau": walk(2400, 0.009, 0.0009), "eur": walk(1.08, 0.004), "dax": walk(18000, 0.009, 0.0004), "dxy": walk(104, 0.003),
         "vix": lvl(16, 0.6).clip(lower=10), "spx": walk(5400, 0.008, 0.0005), "us10": lvl(4.2, 0.04), "real": lvl(1.9, 0.035), "ea10": lvl(2.6, 0.03)}
    for k in S:
        log(k, True, "démo")
    hist = lambda base: [[(datetime.now() - timedelta(weeks=155 - i)).strftime("%Y-%m-%d"), base + random.gauss(0, base * 0.2)] for i in range(156)]
    C = {"gold": {"label": "Or (gérants)", "date": datetime.now().strftime("%Y-%m-%d"), "net": 180000, "idx": 78, "d4": 12000, "d4pct": 2.3, "hist": hist(150000)},
         "eur": {"label": "Euro FX (fonds à levier)", "date": datetime.now().strftime("%Y-%m-%d"), "net": -15000, "idx": 32, "d4": -6000, "d4pct": -0.8, "hist": hist(-10000)}}
    spot = float(S["xau"].iloc[-1]) / 10.85
    now = datetime.now(timezone.utc)
    opts = []
    for d in [3, 10, 17, 31, 45, 80, 108, 199]:
        exp = int((now + timedelta(days=d)).replace(hour=21, minute=0, second=0, microsecond=0).timestamp() * 1000)
        for K in range(int(spot * 0.75), int(spot * 1.25), 1 if abs(d) < 40 else 5):
            m = math.log(K / spot)
            base = math.exp(-m * m / 0.012) * 4000 * (2.2 if K % 10 == 0 else 1) / math.sqrt(d) * (0.6 + random.random() * 0.8)
            iv = 0.17 + 0.6 * m * m - 0.03 * m
            opts.append([exp, K, "C", round(base * (1.4 if m > 0 else 0.6)), round(iv, 4)])
            opts.append([exp, K, "P", round(base * (1.3 if m < 0 else 0.5)), round(iv + 0.01, 4)])
    G = {"spot": spot, "asof": now.strftime("%Y-%m-%d %H:%M UTC"), "opts": opts, "xau_spot": float(S["xau"].iloc[-1]) * 0.996, "spot_src": "démo", "gld_now": spot}
    STATUS.append({"src": "Mode démo", "ok": True, "msg": "données synthétiques"})
    out = assemble(S, C, G)
    t0 = int((datetime.now(timezone.utc) - timedelta(days=60)).timestamp() // 3600 * 3600 * 1000)
    for k, dec in (("xau", 2), ("eur", 5), ("dax", 1)):
        a = out["assets"][k]; p = a["price"] * 0.97; bars = []
        for i in range(60 * 24):
            o = p; c = o * math.exp(random.gauss(0, 0.0022 if k != "eur" else 0.0009) + math.sin(i / 90) * 0.0004)
            hi = max(o, c) * (1 + abs(random.gauss(0, 0.0008))); lo = min(o, c) * (1 - abs(random.gauss(0, 0.0008)))
            bars.append([t0 + i * 3600000, round(o, dec), round(hi, dec), round(lo, dec), round(c, dec)]); p = c
        k_ = a["price"] / bars[-1][4]
        a["h1"] = [[b[0]] + [round(v * k_, dec) for v in b[1:]] for b in bars]
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    out["calendar"] = [{"t": now_ms + m * 60000, "cur": c, "imp": i, "title": t, "fc": "", "prev": ""} for m, c, i, t in
                       [(-90, "EUR", "Medium", "German Factory Orders m/m"), (10, "USD", "High", "Non-Farm Employment Change"), (10, "USD", "High", "Unemployment Rate"),
                        (180, "USD", "Medium", "ISM Services PMI"), (1500, "EUR", "High", "Main Refinancing Rate"), (2900, "USD", "High", "Federal Funds Rate")]]
    bb, p = [], 96000.0
    for i in range(1000):
        o = p; c = o * math.exp(random.gauss(0, 0.006)); bb.append([t0 + i * 3600000, round(o), round(max(o, c) * 1.002), round(min(o, c) * 0.998), round(c)]); p = c
    out["btc"] = {"spot": bb[-1][4], "h1": bb, "opts": [[f"BTC-{d}-{K}-{t}", oi, 50 + 100 * math.log(K / bb[-1][4]) ** 2, bb[-1][4]] for d in ("27DEC26", "29JAN27")
                  for K in range(int(bb[-1][4] * 0.8) // 2000 * 2000, int(bb[-1][4] * 1.2), 2000) for t, oi in (("C", 300 * math.exp(-math.log(K / bb[-1][4]) ** 2 / 0.01) * (1.5 if K > bb[-1][4] else 0.5)), ("P", 300 * math.exp(-math.log(K / bb[-1][4]) ** 2 / 0.01) * (1.5 if K < bb[-1][4] else 0.5)))]}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="site")
    ap.add_argument("--demo", action="store_true")
    a = ap.parse_args()
    data = build_demo() if a.demo else build_live()
    data["demo"] = bool(a.demo)
    here = os.path.dirname(os.path.abspath(__file__))
    tpl = open(os.path.join(here, "template.html"), encoding="utf-8").read()
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    sdo = open(os.path.join(here, "sdo.js"), encoding="utf-8").read()
    html = tpl.replace("/*__DATA__*/null", payload).replace("/*__SDO__*/", sdo)
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)
    with open(os.path.join(a.out, "raw.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    for sub in ("scanner",):
        src = os.path.join(here, sub, "index.html")
        if os.path.exists(src):
            os.makedirs(os.path.join(a.out, sub), exist_ok=True)
            with open(os.path.join(a.out, sub, "index.html"), "w", encoding="utf-8") as f:
                f.write(open(src, encoding="utf-8").read().replace("/*__SDO__*/", sdo))
    btc = os.path.join(here, "btc", "index.html")
    if os.path.exists(btc):
        os.makedirs(os.path.join(a.out, "btc"), exist_ok=True)
        with open(os.path.join(a.out, "btc", "index.html"), "w", encoding="utf-8") as f:
            f.write(open(btc, encoding="utf-8").read().replace("/*__SDO__*/", sdo))
    ok = sum(s["ok"] for s in STATUS)
    print(f"Écrit {a.out}/index.html ({ok}/{len(STATUS)} sources OK)", file=sys.stderr)
    if not data["assets"]:
        sys.exit("Aucune série de prix récupérée : rien à afficher.")


if __name__ == "__main__":
    main()
