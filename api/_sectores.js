// Sector de cada acción y fondos apalancados. Lo usan la lista automática (autoUniverse en _signals.js), para no vigilar
// solo tecnología, y la mesa de la Cartera de Claude (mesa.js). Los nombres son los mismos que lleva "sector" en las
// órdenes de demo/orders.json. Una acción que no está acá sale como "otros". El archivo empieza con "_": no es ruta.

const LIST = {
  "chips e IA": "NVDA AMD AVGO MU INTC QCOM MRVL ARM ASML TSM AMAT LRCX KLAC SNDK IONQ QBTS RGTI QNT NOK WDC STX ORCL DELL SMCI JBL ANET CRWV NBIS CRDO ALAB COHR LITE CIEN GLW TXN ADI NXPI ON MCHP MPWR CBRS AXTI AAOI TSEM HPE VRT KIOXIA FORM AEHR IREN APLD CIFR CORZ HUT",
  "software e internet": "MSFT GOOGL GOOG META AAPL AMZN NFLX CRM ADBE NOW SNOW DDOG CRWD PANW FTNT ZS NET OKTA PLTR APP SHOP UBER ABNB BKNG DASH SPOT PINS SNAP RDDT TTD TWLO MDB TEAM WDAY INTU ACN IBM CSCO DUOL GTLB AKAM ZM U ROKU EBAY MELI SE BABA BIDU JD PDD BILI TTWO EA RBLX PATH AI DOCU HUBS",
  "salud": "LLY GH UNH JNJ PFE MRK ABBV ABT TMO DHR AMGN GILD BMY CVS CI ELV HCA HUM ISRG SYK MDT BSX VRTX REGN MRNA BIIB BNTX NVO AZN NVS GSK SNY ILMN ZTS DXCM HIMS ALNY ARGX INCY TEM MCK COR",
  "consumo": "WMT COST MCD MDLZ KMB TGT HD LOW SBUX CMG YUM NKE LULU TJX ROST KO PEP PG PM MO CL KHC GIS KR DG DLTR ULTA EL DIS CMCSA MAR HLT RCL CCL ANF ONON DECK CROX CAVA DPZ BBY MNST STZ DKNG AZO ORLY CVNA GME AMC",
  "bancos y finanzas": "JPM BAC WFC C GS MS SCHW BLK BX KKR APO AXP V MA PYPL COF USB PNC TFC BRKB SPGI MCO MSCI CME ICE CB PGR AIG MET FISV XYZ AFRM SOFI NU UPST LMND ALLY FUTU",
  "petróleo y energía": "XOM CVX COP OXY SLB HAL EOG DVN FANG MPC PSX VLO KMI WMB OKE EQT LNG BP SHEL TTE PBR YPF ENPH FSLR NEE CEG VST GEV DUK SO OKLO SMR CCJ LEU BE RUN PLUG FLNC USO XLE",
  "industria": "GE CAT DE BA HON RTX LMT NOC GD UPS FDX UNP CSX NSC MMM EMR ETN ITW PH WM CTAS UAL DAL AAL LUV JOBY ACHR RKLB LUNR ASTS LHX TDG URI PWR CMI ROK PCAR FLY KTOS AVAV RDW",
  "materiales": "LIN FCX NEM GOLD B NUE CLF X AA ALB APD SHW DOW DD VALE RIO BHP MP USAR CRML UAMY TMC SCCO GLD SLV",
  "autos": "TSLA GM F RIVN LCID NIO XPEV LI TM RACE QS",
  "cripto": "BTC ETH SOL MSTR COIN HOOD CRCL MARA RIOT CLSK BMNR GLXY SBET BTDR WULF BITF IBIT BNC FWDI",
  "inmuebles": "PLD AMT EQIX SPG O WELL DLR VNQ",
  "bonos": "TLT IEF HYG SHY",
  "índices": "SPY QQQ IWM DIA IVV VOO VT ARKK EEM FXI EWY EWZ"
};
const MAP = {};
Object.keys(LIST).forEach(function (s) { LIST[s].split(" ").forEach(function (t) { if (!MAP[t]) MAP[t] = s; }); });

// Lugares de la lista automática que se reservan por sector (los llenan las que más se operan de cada uno).
const RESERVE = { "salud": 12, "consumo": 14, "bancos y finanzas": 11, "petróleo y energía": 10, "industria": 10, "materiales": 4 };

// Fondos apalancados o inversos: repiten a la acción o al índice que siguen y pierden valor solos con los vaivenes.
// TSMU va acá porque es el nombre que BingX le puso al perpetuo de TSM, que ya está en la lista fija.
const LEVERED = {};
("SOXL SOXS TQQQ SQQQ SPXL SPXS UPRO SPXU TNA TZA UDOW SDOW FNGU FNGD LABU LABD YINN YANG KORU TMF TMV UVXY SVXY VXX UVIX SVIX BOIL KOLD NUGT DUST JNUG JDST ERX ERY GUSH DRIP FAS FAZ TECL TECS WEBL " +
 "NVDL NVDX NVDU NVDD NVD NVDQ TSLL TSLQ TSLZ TSLR TSLT TSLS MSTU MSTX MSTZ MSTP CONL CONI AMDL AMDD DAMD AMZU AMZD AAPU AAPD GGLL GGLS METU METD MSFU MSFD PLTU PLTD TSMU TSMX MUU MUD SNXX SNDU SNDQ SKUU SKDD AVGX AVL AVS MVLL INTW INTD ORCX ORCU CRWG SMCX SMCL BABX NFLU COIG HOOG RGTX QBTX IONX RKLX ASMG ARMG PALU MRAL BMNU CRCG CCUP ANUU ZCSH BITX BITU SBIT ETHU ETHT SOLT").split(" ").forEach(function (t) { LEVERED[t] = true; });

function norm(t) { return String(t || "").toUpperCase().replace(/-USD$/, "").replace(/[.\-]/g, ""); }
function of(t) { return MAP[norm(t)] || "otros"; }
function isLevered(t) { return !!LEVERED[norm(t)]; }

module.exports = { of: of, isLevered: isLevered, RESERVE: RESERVE };
