export interface BaseHolding {
  symbol: string;
  name: string;
  plainEn: string;
  plainZh: string;
  sleeve: "funds" | "companies" | "newer";
  quantity: number;
  averagePrice: number;
}

export const BASE_HOLDINGS: BaseHolding[] = [
  { symbol: "APP", name: "AppLovin", plainEn: "Mobile advertising software", plainZh: "移动广告软件公司", sleeve: "companies", quantity: 25, averagePrice: 289.1 },
  { symbol: "ASTS", name: "AST SpaceMobile", plainEn: "Satellites that connect to phones", plainZh: "直连手机的卫星通信公司", sleeve: "newer", quantity: 25, averagePrice: 52.8 },
  { symbol: "AVGO", name: "Broadcom", plainEn: "Chips for data centers and phones", plainZh: "数据中心与手机芯片公司", sleeve: "companies", quantity: 5, averagePrice: 303 },
  { symbol: "BMNR", name: "BitMine", plainEn: "Bitcoin mining company", plainZh: "比特币挖矿与数字资产公司", sleeve: "newer", quantity: 19.233592, averagePrice: 51.99 },
  { symbol: "CRCL", name: "Circle", plainEn: "Issues the USDC dollar coin", plainZh: "USDC 美元稳定币发行方", sleeve: "newer", quantity: 5, averagePrice: 62.87 },
  { symbol: "CRDO", name: "Credo", plainEn: "Fast connections inside data centers", plainZh: "数据中心高速互连芯片公司", sleeve: "newer", quantity: 15, averagePrice: 132.67 },
  { symbol: "CRWV", name: "CoreWeave", plainEn: "Rents out computers for AI", plainZh: "AI 算力云租用公司", sleeve: "newer", quantity: 30, averagePrice: 62.59 },
  { symbol: "DRAM", name: "Memory ETF", plainEn: "Basket of memory-chip companies", plainZh: "存储芯片公司一篮子基金", sleeve: "funds", quantity: 30, averagePrice: 50.97 },
  { symbol: "FIG", name: "Figma", plainEn: "Design software for product teams", plainZh: "产品团队协作设计软件", sleeve: "newer", quantity: 40, averagePrice: 35.69 },
  { symbol: "GEMI", name: "Gemini", plainEn: "Crypto exchange", plainZh: "加密货币交易平台", sleeve: "newer", quantity: 1, averagePrice: 28 },
  { symbol: "GOOG", name: "Alphabet", plainEn: "Google, YouTube, and cloud", plainZh: "谷歌搜索、YouTube 与云服务", sleeve: "companies", quantity: 20, averagePrice: 336.66 },
  { symbol: "HD", name: "Home Depot", plainEn: "Home-improvement stores", plainZh: "美国大型家居建材零售商", sleeve: "companies", quantity: 50, averagePrice: 307.54 },
  { symbol: "HOOD", name: "Robinhood", plainEn: "Phone app for buying stocks", plainZh: "手机股票交易平台", sleeve: "companies", quantity: 15, averagePrice: 67.67 },
  { symbol: "HROW", name: "Harrow", plainEn: "Eye-care medicines", plainZh: "眼科药物公司", sleeve: "newer", quantity: 20, averagePrice: 30.86 },
  { symbol: "MAGS", name: "Mag 7 ETF", plainEn: "Basket of seven giant tech companies", plainZh: "美国七大科技巨头组合", sleeve: "funds", quantity: 10, averagePrice: 65.74 },
  { symbol: "NCLD", name: "Neocloud ETF", plainEn: "Basket of AI cloud companies", plainZh: "AI 云计算公司组合", sleeve: "funds", quantity: 45, averagePrice: 22.39 },
  { symbol: "NVDA", name: "NVIDIA", plainEn: "The main chip designer for AI", plainZh: "全球领先的 AI 芯片公司", sleeve: "companies", quantity: 30, averagePrice: 172.08 },
  { symbol: "ORCL", name: "Oracle", plainEn: "Business software and cloud", plainZh: "企业软件与云计算公司", sleeve: "companies", quantity: 15, averagePrice: 126.29 },
  { symbol: "QQQ", name: "Nasdaq 100", plainEn: "Basket of the biggest Nasdaq companies", plainZh: "纳斯达克 100 家大型公司组合", sleeve: "funds", quantity: 15, averagePrice: 685.6 },
  { symbol: "RCL", name: "Royal Caribbean", plainEn: "Cruise line", plainZh: "皇家加勒比邮轮公司", sleeve: "companies", quantity: 8, averagePrice: 223.93 },
  { symbol: "SCHG", name: "Schwab Growth", plainEn: "Basket of large, faster-growing US companies", plainZh: "美国大型成长股组合", sleeve: "funds", quantity: 10, averagePrice: 32.4 },
  { symbol: "SMH", name: "Chip ETF", plainEn: "Basket of semiconductor companies", plainZh: "半导体芯片公司组合", sleeve: "funds", quantity: 13, averagePrice: 398.95 },
  { symbol: "SOXX", name: "Semiconductor ETF", plainEn: "Another large basket of chip companies", plainZh: "另一个大型芯片公司组合", sleeve: "funds", quantity: 150, averagePrice: 174.49 },
  { symbol: "SPY", name: "S&P 500", plainEn: "Basket of 500 large US companies", plainZh: "美国 500 家大型公司组合", sleeve: "funds", quantity: 20, averagePrice: 661.81 },
  { symbol: "TSLA", name: "Tesla", plainEn: "Electric cars and energy", plainZh: "电动车与能源公司", sleeve: "companies", quantity: 50, averagePrice: 389.78 },
  { symbol: "VOO", name: "Vanguard S&P 500", plainEn: "Same 500 large US companies, lower fee", plainZh: "同样跟踪 500 家美国大公司，费率更低", sleeve: "funds", quantity: 58, averagePrice: 612.7 },
  { symbol: "VST", name: "Vistra", plainEn: "Power plants and electricity", plainZh: "发电厂与电力能源公司", sleeve: "companies", quantity: 10, averagePrice: 129.1 },
  { symbol: "WMT", name: "Walmart", plainEn: "The big-box store", plainZh: "沃尔玛大型连锁超市", sleeve: "companies", quantity: 10, averagePrice: 104.02 },
];

export const ALL_SYMBOLS: string[] = BASE_HOLDINGS.map((h) => h.symbol);

export const HOLDING_MAP: Record<string, BaseHolding> = Object.fromEntries(
  BASE_HOLDINGS.map((h) => [h.symbol, h])
);
