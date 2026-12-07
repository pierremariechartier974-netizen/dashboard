import yfinance as yf, requests, datetime as dt
for t in ["^GDAXI","FDAX=F","DAX=F","FDXM=F","DY=F","GDAXI=F","FDXS=F","^GDAXIF","DAXEX.DE","EXS1.DE","^STOXX50E","FESX=F","ES=F"]:
    try:
        df=yf.download(t,period="2d",interval="5m",progress=False)
        print(t, len(df), df.index[-1] if len(df) else None, float(df["Close"].iloc[-1].iloc[0]) if len(df) else None)
    except Exception as e: print(t,"ERR",e)
for u in ["https://stooq.com/q/l/?s=fdax.f&f=sd2t2ohlc&h&e=csv","https://stooq.com/q/l/?s=dax.f&f=sd2t2ohlc&h&e=csv","https://stooq.com/q/l/?s=^dax&f=sd2t2ohlc&h&e=csv","https://stooq.com/q/l/?s=de40.c&f=sd2t2ohlc&h&e=csv"]:
    try: print(u, requests.get(u,timeout=10,headers={"user-agent":"Mozilla/5.0"}).text[:200].replace("\n"," | "))
    except Exception as e: print(u,"ERR",e)
for u in ["https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/DE40/EUR","https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/GER40/EUR"]:
    try: print(u, requests.get(u,timeout=10).text[:300])
    except Exception as e: print(u,"ERR",e)
print("UTC", dt.datetime.utcnow())
