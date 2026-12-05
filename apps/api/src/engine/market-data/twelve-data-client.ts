import axios from "axios";

const BASE_URL = "https://api.twelvedata.com";
const API_KEY = process.env.TWELVE_DATA_API_KEY;

if (!API_KEY) throw new Error("TWELVE_DATA_API_KEY is required");

// Node v24 Windows DNS workaround — use pre-resolved IP from resolve-db-hosts.ts
// preload if available, falling back to hostname. Pass the original hostname as
// the Host header so Twelve Data's CDN routes correctly.
const RESOLVED_IP = process.env["RESOLVED_HOST_API_TWELVEDATA_COM"];
const EFFECTIVE_BASE = RESOLVED_IP
  ? `https://${RESOLVED_IP}`
  : BASE_URL;
const HOST_HEADER = RESOLVED_IP ? { Host: "api.twelvedata.com" } : {};

export type TwelveDataCandle = {
  datetime: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string | null;
};

type TimeSeriesResponse = {
  meta: { symbol: string; interval: string };
  values: TwelveDataCandle[];
  status: string;
};

// Twelve Data free tier: 800 req/day, 8 req/min
// We space requests 8s apart to stay under the per-minute limit
const RATE_LIMIT_MS = 8_000;

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function fetchTimeSeries(
  symbol: string,
  interval: string,
  outputsize: number = 5000,
  startDate?: string,
  endDate?: string,
): Promise<TwelveDataCandle[]> {
  const params: Record<string, string | number> = {
    symbol,
    interval,
    outputsize,
    apikey: API_KEY!,
    format: "JSON",
    order: "ASC",
  };

  if (startDate) params["start_date"] = startDate;
  if (endDate)   params["end_date"]   = endDate;

  const { data } = await axios.get<TimeSeriesResponse>(`${EFFECTIVE_BASE}/time_series`, {
    params,
    headers: { ...HOST_HEADER },
    httpsAgent: RESOLVED_IP
      ? new (await import("https")).Agent({ servername: "api.twelvedata.com" })
      : undefined,
  });

  if (data.status === "error") {
    throw new Error(`Twelve Data error for ${symbol} ${interval}: ${JSON.stringify(data)}`);
  }

  return data.values ?? [];
}

export { RATE_LIMIT_MS, sleep };
