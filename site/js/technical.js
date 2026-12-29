/* 瞰·清 · 技术面计算（道氏理论 + 波浪理论辅助识别）
 * Pure functions, no dependencies. All calculations use the stock's real
 * OHLCV history passed in; nothing here predicts or guarantees future prices.
 */
(function (global) {
  'use strict';

  function isNum(v) {
    return v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v));
  }

  function round(v, digits) {
    if (!isNum(v)) return null;
    const d = digits === undefined ? 4 : digits;
    const f = Math.pow(10, d);
    return Math.round(Number(v) * f) / f;
  }

  function avg(arr) {
    if (!arr || !arr.length) return null;
    let sum = 0;
    for (let i = 0; i < arr.length; i += 1) sum += Number(arr[i]);
    return sum / arr.length;
  }

  function smaSeries(values, period) {
    const out = new Array(values.length).fill(null);
    let running = 0;
    for (let i = 0; i < values.length; i += 1) {
      running += values[i];
      if (i >= period) running -= values[i - period];
      if (i >= period - 1) out[i] = running / period;
    }
    return out;
  }

  function emaSeries(values, period) {
    const out = new Array(values.length).fill(null);
    if (!values.length) return out;
    const k = 2 / (period + 1);
    let prev = values[0];
    out[0] = prev;
    for (let i = 1; i < values.length; i += 1) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function lastValue(arr) {
    if (!arr || !arr.length) return null;
    const v = arr[arr.length - 1];
    return isNum(v) ? Number(v) : null;
  }

  function pstr(v) {
    if (!isNum(v)) return '—';
    const d = Math.abs(Number(v)) < 10 ? 3 : 2;
    return Number(v).toFixed(d);
  }

  function pct(v) {
    if (!isNum(v)) return '—';
    const n = Number(v);
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  function mmdd(date) {
    return String(date || '').slice(5, 10) || '—';
  }

  function rsiLatest(closes, period) {
    if (!closes || closes.length <= period) return null;
    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= period; i += 1) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gainSum += diff;
      else lossSum += -diff;
    }
    let avgGain = gainSum / period;
    let avgLoss = lossSum / period;
    for (let i = period + 1; i < closes.length; i += 1) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }

  function kdjLatest(rows, period) {
    let k = 50;
    let d = 50;
    let prevK = 50;
    let prevD = 50;
    let j = 50;
    for (let i = 0; i < rows.length; i += 1) {
      const start = Math.max(0, i - period + 1);
      let high = rows[start].high;
      let low = rows[start].low;
      for (let x = start + 1; x <= i; x += 1) {
        if (rows[x].high > high) high = rows[x].high;
        if (rows[x].low < low) low = rows[x].low;
      }
      const rsv = high === low ? 50 : ((rows[i].close - low) / (high - low)) * 100;
      prevK = k;
      prevD = d;
      k = (2 / 3) * k + (1 / 3) * rsv;
      d = (2 / 3) * d + (1 / 3) * k;
      j = 3 * k - 2 * d;
    }
    let cross = '';
    if (prevK <= prevD && k > d) cross = '金叉';
    else if (prevK >= prevD && k < d) cross = '死叉';
    return { k: k, d: d, j: j, cross: cross };
  }

  function zigzagPivots(rows, pctThreshold) {
    const th = pctThreshold / 100;
    const pivots = [];
    if (!rows.length) return pivots;
    let direction = 0;
    let extIdx = 0;
    let extPrice = rows[0].close;
    for (let i = 1; i < rows.length; i += 1) {
      const price = rows[i].close;
      if (direction === 0) {
        if (price >= extPrice * (1 + th)) {
          pivots.push({ index: extIdx, date: rows[extIdx].date, price: extPrice, type: 'L' });
          direction = 1;
          extIdx = i;
          extPrice = price;
        } else if (price <= extPrice * (1 - th)) {
          pivots.push({ index: extIdx, date: rows[extIdx].date, price: extPrice, type: 'H' });
          direction = -1;
          extIdx = i;
          extPrice = price;
        }
      } else if (direction === 1) {
        if (price > extPrice) {
          extIdx = i;
          extPrice = price;
        } else if (price <= extPrice * (1 - th)) {
          pivots.push({ index: extIdx, date: rows[extIdx].date, price: extPrice, type: 'H' });
          direction = -1;
          extIdx = i;
          extPrice = price;
        }
      } else if (price < extPrice) {
        extIdx = i;
        extPrice = price;
      } else if (price >= extPrice * (1 + th)) {
        pivots.push({ index: extIdx, date: rows[extIdx].date, price: extPrice, type: 'L' });
        direction = 1;
        extIdx = i;
        extPrice = price;
      }
    }
    if (direction !== 0) {
      pivots.push({
        index: extIdx,
        date: rows[extIdx].date,
        price: extPrice,
        type: direction === 1 ? 'H' : 'L',
        current: extIdx === rows.length - 1,
      });
    }
    return pivots;
  }

  function argExtreme(rows, wantMax) {
    let idx = 0;
    for (let i = 1; i < rows.length; i += 1) {
      if (wantMax ? rows[i].close > rows[idx].close : rows[i].close < rows[idx].close) idx = i;
    }
    return idx;
  }

  function buildFib(rows, price) {
    const recent = rows.slice(-60);
    if (recent.length < 10) return null;
    const lowIdx = argExtreme(recent, false);
    const highIdx = argExtreme(recent, true);
    const lowRow = recent[lowIdx];
    const highRow = recent[highIdx];
    const range = highRow.close - lowRow.close;
    if (!(range > 0)) return null;
    const direction = lowIdx < highIdx ? 'up' : 'down';
    const ratio = direction === 'up'
      ? (highRow.close - price) / range
      : (price - lowRow.close) / range;
    let zone = '';
    let tone = 'neutral';
    if (direction === 'up') {
      if (ratio < 0.236) { zone = '接近高点（强势区）'; tone = 'strong'; }
      else if (ratio < 0.382) { zone = '浅回撤区（0.236–0.382）'; tone = 'strong'; }
      else if (ratio <= 0.618) { zone = '黄金回撤区（0.382–0.618）'; tone = 'neutral'; }
      else if (ratio <= 0.786) { zone = '深度回撤区（0.618–0.786）'; tone = 'weak'; }
      else { zone = '接近起点（回撤超过 0.786）'; tone = 'weak'; }
    } else {
      if (ratio < 0.236) { zone = '弱反弹区（0.236 以下）'; tone = 'weak'; }
      else if (ratio < 0.382) { zone = '温和反弹区（0.236–0.382）'; tone = 'weak'; }
      else if (ratio <= 0.618) { zone = '黄金反弹区（0.382–0.618）'; tone = 'neutral'; }
      else if (ratio <= 0.786) { zone = '强反弹区（0.618–0.786）'; tone = 'strong'; }
      else { zone = '接近前高（反弹超过 0.786）'; tone = 'strong'; }
    }
    const ratios = [0.382, 0.5, 0.618, 0.786];
    const levels = ratios.map(function (r) {
      const value = direction === 'up'
        ? highRow.close - range * r
        : lowRow.close + range * r;
      return {
        ratio: r,
        label: (r * 100).toFixed(1) + '%',
        price: round(value, 4),
      };
    });
    const extensions = [1.272, 1.618].map(function (e) {
      const value = direction === 'up'
        ? lowRow.close + range * e
        : highRow.close - range * e;
      return { ratio: e, label: (e * 100).toFixed(1) + '% 扩展', price: round(value, 4) };
    });
    return {
      direction: direction,
      low: { date: lowRow.date, price: lowRow.close, index: lowIdx },
      high: { date: highRow.date, price: highRow.close, index: highIdx },
      range: range,
      ratio: ratio,
      zone: zone,
      tone: tone,
      levels: levels,
      extensions: extensions,
    };
  }

  function buildSignals(input) {
    const { price, ma5, ma10, ma20, ma60, macd, rsi, kdj, boll, volume, dowTrend } = input;
    const list = [];
    function add(name, state, value, text) {
      list.push({ name: name, state: state, value: value, text: text });
    }
    if (isNum(ma20)) {
      const state = price > ma20 * 1.002 ? 'bull' : price < ma20 * 0.998 ? 'bear' : 'neutral';
      add('均线位置', state, pstr(price) + ' / ' + pstr(ma20), '现价' + (state === 'bull' ? '站上' : state === 'bear' ? '低于' : '贴近') + ' MA20（' + pstr(ma20) + '）');
    }
    if (isNum(ma5) && isNum(ma10) && isNum(ma20)) {
      let state = 'neutral';
      let label = '均线交织';
      if (ma5 > ma10 && ma10 > ma20) { state = 'bull'; label = 'MA5 > MA10 > MA20，多头排列'; }
      else if (ma5 < ma10 && ma10 < ma20) { state = 'bear'; label = 'MA5 < MA10 < MA20，空头排列'; }
      add('均线排列', state, label, label);
    }
    if (isNum(ma20) && isNum(ma60)) {
      const state = ma20 > ma60 ? 'bull' : 'bear';
      add('中期均线', state, 'MA20 ' + (state === 'bull' ? '>' : '<') + ' MA60', 'MA20 ' + pstr(ma20) + (state === 'bull' ? ' 在 ' : ' 在 ') + 'MA60 ' + pstr(ma60) + (state === 'bull' ? ' 上方' : ' 下方'));
    }
    if (macd) {
      const state = macd.dif > macd.dea ? 'bull' : 'bear';
      add('MACD', state, 'DIF ' + pstr(macd.dif) + ' / DEA ' + pstr(macd.dea), (macd.cross ? macd.cross + '；' : '') + 'DIF ' + (state === 'bull' ? '在 DEA 上方' : '在 DEA 下方') + '，柱值 ' + pstr(macd.hist));
    }
    if (isNum(rsi)) {
      let state = 'neutral';
      let label = '中性';
      if (rsi >= 70) { label = '超买区（≥70）'; }
      else if (rsi > 55) { state = 'bull'; label = '偏强（55–70）'; }
      else if (rsi >= 45) { label = '中性（45–55）'; }
      else if (rsi > 30) { state = 'bear'; label = '偏弱（30–45）'; }
      else { label = '超卖区（≤30）'; }
      add('RSI14', state, rsi.toFixed(1) + ' · ' + label, 'RSI14 = ' + rsi.toFixed(1) + '，' + label);
    }
    if (kdj) {
      let state = kdj.k > kdj.d ? 'bull' : 'bear';
      let note = kdj.k > kdj.d ? 'K 在 D 上方' : 'K 在 D 下方';
      if (kdj.j > 100) note += '，J 值超买';
      else if (kdj.j < 0) note += '，J 值超卖';
      add('KDJ', state, 'K ' + kdj.k.toFixed(1) + ' / D ' + kdj.d.toFixed(1) + ' / J ' + kdj.j.toFixed(1), (kdj.cross ? kdj.cross + '；' : '') + note);
    }
    if (boll) {
      let state = price > boll.mid ? 'bull' : 'bear';
      if (price > boll.upper) state = 'bull';
      else if (price < boll.lower) state = 'bear';
      add('BOLL', state, '%B ' + (boll.pos * 100).toFixed(0) + '%', '现价位于布林' + (boll.pos > 1 ? '上轨上方（超买/强势）' : boll.pos < 0 ? '下轨下方（超卖/弱势）' : boll.pos >= 0.5 ? '中轨与上轨之间' : '中轨与下轨之间'));
    }
    if (volume && isNum(volume.ratio)) {
      let state = 'neutral';
      let label = '量能平稳';
      if (volume.changePct >= 0 && volume.ratio >= 1.2) { state = 'bull'; label = '放量上涨'; }
      else if (volume.changePct < 0 && volume.ratio >= 1.2) { state = 'bear'; label = '放量下跌'; }
      else if (volume.changePct < 0 && volume.ratio < 0.8) { label = '缩量回调'; }
      else if (volume.changePct >= 0 && volume.ratio < 0.8) { label = '缩量上涨'; }
      add('量价', state, '成交量 / 20日均量 = ' + volume.ratio.toFixed(2), label + '；当日涨跌 ' + pct(volume.changePct));
    }
    if (dowTrend) {
      const state = dowTrend === 'up' ? 'bull' : dowTrend === 'down' ? 'bear' : 'neutral';
      add('道氏趋势', state, dowTrend === 'up' ? '上升' : dowTrend === 'down' ? '下降' : '震荡', dowTrend === 'up' ? '波段高点、低点同向抬高' : dowTrend === 'down' ? '波段高点、低点同向降低' : '波段高低点未同向确认');
    }
    const bull = list.filter(function (s) { return s.state === 'bull'; }).length;
    const bear = list.filter(function (s) { return s.state === 'bear'; }).length;
    const neutral = list.length - bull - bear;
    let key = 'neutral';
    let label = '中性均衡';
    if (bull - bear >= 3) { key = 'strong'; label = '偏强'; }
    else if (bear - bull >= 3) { key = 'weak'; label = '偏弱'; }
    return { list: list, bull: bull, bear: bear, neutral: neutral, total: list.length, key: key, label: label };
  }

  function calcTechnical(history, quote, opts) {
    const clean = (history || [])
      .filter(function (r) {
        return r && r.date && isNum(r.open) && isNum(r.high) && isNum(r.low) && isNum(r.close);
      })
      .map(function (r) {
        return {
          date: String(r.date),
          open: Number(r.open),
          high: Number(r.high),
          low: Number(r.low),
          close: Number(r.close),
          volume: isNum(r.volume) ? Number(r.volume) : 0,
        };
      })
      .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; })
      .slice(-90);
    if (clean.length < 15) {
      return { ok: false, reason: '历史行情不足 15 个交易日，暂不做技术分析。' };
    }
    const rows = clean;
    const n = rows.length;
    const closes = rows.map(function (r) { return r.close; });
    const volumes = rows.map(function (r) { return r.volume; });
    const price = quote && isNum(quote.price) ? Number(quote.price) : closes[n - 1];

    const ma5Arr = smaSeries(closes, 5);
    const ma10Arr = smaSeries(closes, 10);
    const ma20Arr = smaSeries(closes, 20);
    const ma60Arr = smaSeries(closes, 60);
    const ma5 = lastValue(ma5Arr);
    const ma10 = lastValue(ma10Arr);
    const ma20 = lastValue(ma20Arr);
    const ma60 = lastValue(ma60Arr);

    const ema12 = emaSeries(closes, 12);
    const ema26 = emaSeries(closes, 26);
    const difArr = closes.map(function (c, i) { return ema12[i] - ema26[i]; });
    const deaArr = emaSeries(difArr, 9);
    const histArr = difArr.map(function (v, i) { return (v - deaArr[i]) * 2; });
    const dif = difArr[n - 1];
    const dea = deaArr[n - 1];
    const hist = histArr[n - 1];
    let macdCross = '';
    if (n >= 2) {
      const prevDif = difArr[n - 2];
      const prevDea = deaArr[n - 2];
      if (prevDif <= prevDea && dif > dea) macdCross = '金叉';
      else if (prevDif >= prevDea && dif < dea) macdCross = '死叉';
    }
    const macd = { dif: dif, dea: dea, hist: hist, cross: macdCross, state: dif > dea ? '多头' : dif < dea ? '空头' : '持平' };

    const rsi = rsiLatest(closes, 14);
    const kdj = kdjLatest(rows, 9);

    const bollWindow = closes.slice(-20);
    const bollMid = avg(bollWindow);
    let bollStd = 0;
    if (bollWindow.length && isNum(bollMid)) {
      bollStd = Math.sqrt(avg(bollWindow.map(function (x) { return Math.pow(x - bollMid, 2); })) || 0);
    }
    const bollUpper = isNum(bollMid) ? bollMid + 2 * bollStd : null;
    const bollLower = isNum(bollMid) ? bollMid - 2 * bollStd : null;
    const bollPos = isNum(bollUpper) && isNum(bollLower) && bollUpper !== bollLower
      ? (price - bollLower) / (bollUpper - bollLower)
      : 0.5;
    const boll = { upper: bollUpper, mid: bollMid, lower: bollLower, std: bollStd, pos: bollPos };

    const trs = [];
    for (let i = 1; i < n; i += 1) {
      trs.push(Math.max(rows[i].high - rows[i].low, Math.abs(rows[i].high - closes[i - 1]), Math.abs(rows[i].low - closes[i - 1])));
    }
    const atr = avg(trs.slice(-14)) || 0;
    const atrPct = price ? (atr / price) * 100 : 0;

    const avgVol5 = avg(volumes.slice(-5));
    const avgVol20 = avg(volumes.slice(-20));
    const volRatio = avgVol20 ? volumes[n - 1] / avgVol20 : null;
    const changePct = n >= 2 ? ((closes[n - 1] / closes[n - 2]) - 1) * 100 : 0;
    const volume = {
      latest: volumes[n - 1],
      avg5: avgVol5,
      avg20: avgVol20,
      ratio: volRatio,
      changePct: changePct,
    };

    let zigPct = Math.max(3, Math.min(6, Math.round(atrPct * 1.2 * 2) / 2));
    if (!isNum(zigPct) || zigPct <= 0) zigPct = 5;
    let pivots = zigzagPivots(rows, zigPct);
    if (pivots.length < 4 && zigPct > 3) {
      zigPct = 3;
      pivots = zigzagPivots(rows, zigPct);
    }
    const highs = pivots.filter(function (p) { return p.type === 'H'; });
    const lows = pivots.filter(function (p) { return p.type === 'L'; });
    const lastHigh = highs.length ? highs[highs.length - 1] : null;
    const prevHigh = highs.length >= 2 ? highs[highs.length - 2] : null;
    const lastLow = lows.length ? lows[lows.length - 1] : null;
    const prevLow = lows.length >= 2 ? lows[lows.length - 2] : null;
    const hh = lastHigh && prevHigh ? lastHigh.price > prevHigh.price : null;
    const hl = lastLow && prevLow ? lastLow.price > prevLow.price : null;
    const ma20VsMa60 = isNum(ma20) && isNum(ma60) ? ma20 > ma60 : null;
    const priceVsMa60 = isNum(ma60) ? price > ma60 : null;
    let trend = 'range';
    if (hh === true && hl === true) trend = 'up';
    else if (hh === false && hl === false) trend = 'down';
    else if (hh === null || hl === null) {
      if (priceVsMa60 === true && ma20VsMa60 === true) trend = 'up';
      else if (priceVsMa60 === false && ma20VsMa60 === false) trend = 'down';
    }
    const lastPivot = pivots.length ? pivots[pivots.length - 1] : null;

    const highSeq = highs.slice(-2).map(function (p) { return mmdd(p.date) + ' ' + pstr(p.price); }).join(' → ');
    const lowSeq = lows.slice(-2).map(function (p) { return mmdd(p.date) + ' ' + pstr(p.price); }).join(' → ');
    let dowLabel = trend === 'up' ? '上升趋势' : trend === 'down' ? '下降趋势' : '震荡整理';
    let dowSub = '';
    if (trend === 'up') {
      if (lastPivot && lastPivot.type === 'L') dowSub = '上升趋势中的次级回调';
      else if (lastHigh && price >= lastHigh.price * 0.995) dowSub = '上升趋势延续 · 逼近/创波段新高';
      else dowSub = '上升趋势延续 · 高位整理';
    } else if (trend === 'down') {
      if (lastPivot && lastPivot.type === 'H') dowSub = '下降趋势中的次级反弹';
      else if (lastLow && price <= lastLow.price * 1.005) dowSub = '下降趋势延续 · 逼近/创波段新低';
      else dowSub = '下降趋势延续 · 低位整理';
    } else {
      dowSub = lastPivot && lastPivot.type === 'H' ? '箱体上沿附近 · 测试压力' : '箱体下沿附近 · 测试支撑';
    }
    let dowQualifier = '';
    if (trend === 'up' && priceVsMa60 === false) dowQualifier = 'MA60 尚未站上';
    else if (trend === 'down' && priceVsMa60 === true) dowQualifier = 'MA60 上方反弹';
    else if (trend === 'range') dowQualifier = '波段高低点未同向确认';

    const hState = hh === true ? '高点抬高（HH）' : hh === false ? '高点未抬高（LH/持平）' : '高点样本不足';
    const lState = hl === true ? '低点抬高（HL）' : hl === false ? '低点未抬高（LL/持平）' : '低点样本不足';
    const maBattleText = isNum(ma20) && isNum(ma60)
      ? '现价' + (priceVsMa60 ? '在' : '低于') + ' MA60 ' + pstr(ma60) + '，MA20 ' + pstr(ma20) + (ma20VsMa60 ? ' 在 MA60 上方' : ' 在 MA60 下方')
      : 'MA60 数据不足';
    let volText = '成交量数据不足';
    if (isNum(volRatio)) {
      if (changePct >= 0 && volRatio >= 1.2) volText = '放量上涨（量价配合）';
      else if (changePct < 0 && volRatio >= 1.2) volText = '放量下跌（抛压较重）';
      else if (changePct < 0 && volRatio < 0.8) volText = '缩量回调（抛压减轻）';
      else if (changePct >= 0 && volRatio < 0.8) volText = '缩量上涨（追高需谨慎）';
      else volText = '量能平稳';
    }
    const dowSummary = '近期高点：' + (highSeq || '样本不足') + '（' + hState + '）；近期低点：' + (lowSeq || '样本不足') + '（' + lState + '）。' + maBattleText + '；量价：' + volText + '。';

    // 支撑 / 压力位：取最近波段点、MA20/MA60、布林轨道、60 日高低点
    const supports = [];
    const resistances = [];
    function addLevel(arr, value, label) {
      if (!isNum(value) || value <= 0) return;
      const dup = arr.some(function (x) { return Math.abs(x.price - value) / value < 0.006; });
      if (!dup) arr.push({ price: round(value, 4), label: label });
    }
    const recent60 = closes.slice(-60);
    const low60 = Math.min.apply(null, recent60);
    const high60 = Math.max.apply(null, recent60);
    lows.slice(-3).forEach(function (p) {
      if (p.price < price) addLevel(supports, p.price, '波段低点 ' + mmdd(p.date));
    });
    if (isNum(ma20) && ma20 < price) addLevel(supports, ma20, 'MA20');
    if (isNum(ma60) && ma60 < price) addLevel(supports, ma60, 'MA60');
    if (isNum(bollLower) && bollLower < price) addLevel(supports, bollLower, '布林下轨');
    if (low60 < price) addLevel(supports, low60, '60日低点');

    highs.slice(-3).forEach(function (p) {
      if (p.price > price) addLevel(resistances, p.price, '波段高点 ' + mmdd(p.date));
    });
    if (isNum(ma20) && ma20 > price) addLevel(resistances, ma20, 'MA20');
    if (isNum(ma60) && ma60 > price) addLevel(resistances, ma60, 'MA60');
    if (isNum(bollUpper) && bollUpper > price) addLevel(resistances, bollUpper, '布林上轨');
    if (high60 > price) addLevel(resistances, high60, '60日高点');

    supports.sort(function (a, b) { return b.price - a.price; });
    resistances.sort(function (a, b) { return a.price - b.price; });
    const levels = { supports: supports.slice(0, 3), resistances: resistances.slice(0, 3) };

    // 波浪结构
    let upLegs = 0;
    let downLegs = 0;
    for (let i = 1; i < pivots.length; i += 1) {
      if (pivots[i - 1].type === 'L' && pivots[i].type === 'H') upLegs += 1;
      if (pivots[i - 1].type === 'H' && pivots[i].type === 'L') downLegs += 1;
    }
    const lastHighForText = lastHigh || { date: '—', price: price };
    const lastLowForText = lastLow || { date: '—', price: price };
    let waveLabel = '震荡整理浪';
    let waveTone = 'flat';
    let wavePosition = '';
    if (!pivots.length) {
      waveLabel = '波段样本不足';
      wavePosition = '近 60 日价格波动未达到自动识别阈值，暂时无法划分有效波段。';
    } else if (trend === 'up') {
      waveTone = 'up';
      if (lastPivot.type === 'L') {
        const fromHigh = ((price / lastHighForText.price) - 1) * 100;
        waveLabel = '上升趋势 · 调整浪';
        wavePosition = '从 ' + mmdd(lastHighForText.date) + ' 高点 ' + pstr(lastHighForText.price) + ' 回落 ' + pct(fromHigh) + '，当前处于上升趋势中的调整段（常见第2浪或第4浪）；最近低点 ' + mmdd(lastLowForText.date) + ' ' + pstr(lastLowForText.price) + ' 是调整是否结束的关键观察位。';
      } else {
        const fromLow = ((price / lastLowForText.price) - 1) * 100;
        const stage = upLegs >= 4 ? '后段' : upLegs >= 2 ? '中段' : '初段';
        waveLabel = '上升波段 · ' + stage + '（自动 ' + upLegs + ' 段上升）';
        wavePosition = '近 60 日自动划分 ' + upLegs + ' 段上升、' + downLegs + ' 段回调；现价较最近低点 ' + mmdd(lastLowForText.date) + ' ' + pstr(lastLowForText.price) + ' 反弹 ' + pct(fromLow) + '，处于第 ' + upLegs + ' 段上升' + (upLegs >= 4 ? '；按五浪推动框架已属后段/延伸段，浪号需结合更大级别人工复核，注意高位震荡与量价背离。' : '（后续突破前高可确认推动延续，跌破最近低点则此划分失效）。');
      }
    } else if (trend === 'down') {
      waveTone = 'down';
      if (lastPivot.type === 'H') {
        const fromLow = ((price / lastLowForText.price) - 1) * 100;
        waveLabel = '下降趋势 · 反弹浪';
        wavePosition = '从 ' + mmdd(lastLowForText.date) + ' 低点 ' + pstr(lastLowForText.price) + ' 反弹 ' + pct(fromLow) + '，当前处于下降趋势中的反弹段（常见 B 浪或第2浪）；最近高点 ' + mmdd(lastHighForText.date) + ' ' + pstr(lastHighForText.price) + ' 是反弹能否延续的关键压力。';
      } else {
        const fromHigh = ((price / lastHighForText.price) - 1) * 100;
        const stage = downLegs >= 4 ? '后段' : downLegs >= 2 ? '中段' : '初段';
        waveLabel = '下降波段 · ' + stage + '（自动 ' + downLegs + ' 段下跌）';
        wavePosition = '近 60 日自动划分 ' + downLegs + ' 段下跌、' + upLegs + ' 段反弹；现价较最近高点 ' + mmdd(lastHighForText.date) + ' ' + pstr(lastHighForText.price) + ' 下跌 ' + pct(fromHigh) + '，处于第 ' + downLegs + ' 段下跌' + (downLegs >= 4 ? '；按五浪推动框架已属后段/延伸段，浪号需结合更大级别人工复核，关注止跌与量能变化。' : '（若跌破前低则下跌延续，站上最近高点则此划分失效）。');
      }
    } else {
      waveTone = 'flat';
      if (lastPivot.type === 'H') {
        waveLabel = '震荡整理浪 · 上沿测试';
        wavePosition = '近 60 日波段高点、低点未同向确认，暂按震荡整理处理；现价接近上沿 ' + mmdd(lastHighForText.date) + ' 高点 ' + pstr(lastHighForText.price) + '，突破前按压力看待，突破后需重新划分浪型。';
      } else {
        waveLabel = '震荡整理浪 · 下沿测试';
        wavePosition = '近 60 日波段高点、低点未同向确认，暂按震荡整理处理；现价接近下沿 ' + mmdd(lastLowForText.date) + ' 低点 ' + pstr(lastLowForText.price) + '，跌破前按支撑看待，跌破后需重新划分浪型。';
      }
    }

    let ruleNote = '';
    if (trend === 'up' && lastLow) {
      ruleNote = price >= lastLow.price
        ? '结构检查：现价 ' + pstr(price) + ' 位于最近波段低点 ' + pstr(lastLow.price) + ' 上方，上升结构暂未破；若收盘跌破 ' + pstr(lastLow.price) + '，浪型需重划。'
        : '结构检查：现价 ' + pstr(price) + ' 已跌破最近波段低点 ' + pstr(lastLow.price) + '，原本上升推动结构失效，需按调整浪重新划分。';
    } else if (trend === 'down' && lastHigh) {
      ruleNote = price <= lastHigh.price
        ? '结构检查：现价 ' + pstr(price) + ' 位于最近波段高点 ' + pstr(lastHigh.price) + ' 下方，下降结构暂未破；若收盘站上 ' + pstr(lastHigh.price) + '，浪型需重划。'
        : '结构检查：现价 ' + pstr(price) + ' 已站上最近波段高点 ' + pstr(lastHigh.price) + '，原本下降推动结构失效，需按反弹浪重新划分。';
    } else if (lastHigh && lastLow) {
      ruleNote = '区间检查：上方看 ' + pstr(lastHigh.price) + '（' + mmdd(lastHigh.date) + ' 高点），下方看 ' + pstr(lastLow.price) + '（' + mmdd(lastLow.date) + ' 低点）；突破或跌破后再判断新趋势。';
    }

    const fib = buildFib(rows, price);

    // 最近 6 个波段点及逐点解释
    const pointSlice = pivots.slice(-6);
    const circles = ['①', '②', '③', '④', '⑤', '⑥'];
    const points = pointSlice.map(function (p, idx) {
      const prevSame = p.type === 'H'
        ? highs[highs.indexOf(p) - 1]
        : lows[lows.indexOf(p) - 1];
      let compare = '';
      let compareText = '';
      if (prevSame) {
        if (p.type === 'H') {
          if (p.price > prevSame.price) { compare = 'HH'; compareText = '高点抬高（HH），高于前高 ' + pstr(prevSame.price); }
          else if (p.price < prevSame.price) { compare = 'LH'; compareText = '高点降低（LH），低于前高 ' + pstr(prevSame.price); }
          else { compare = 'EQ'; compareText = '与前高 ' + pstr(prevSame.price) + ' 持平'; }
        } else if (p.price > prevSame.price) { compare = 'HL'; compareText = '低点抬高（HL），高于前低 ' + pstr(prevSame.price); }
        else if (p.price < prevSame.price) { compare = 'LL'; compareText = '低点降低（LL），低于前低 ' + pstr(prevSame.price); }
        else { compare = 'EQ'; compareText = '与前低 ' + pstr(prevSame.price) + ' 持平'; }
      } else {
        compareText = '图中第一个' + (p.type === 'H' ? '波段高点' : '波段低点');
      }
      const prevPivot = idx > 0 ? pointSlice[idx - 1] : null;
      const changePct = prevPivot ? ((p.price / prevPivot.price) - 1) * 100 : null;
      return {
        no: idx + 1,
        label: circles[idx] || String(idx + 1),
        index: p.index,
        date: p.date,
        price: p.price,
        type: p.type,
        typeLabel: p.type === 'H' ? '高点' : '低点',
        compare: compare,
        changePct: changePct,
        explain: compareText + (changePct === null ? '' : '；较图中' + (circles[idx - 1] || '前一点') + ' ' + pct(changePct)),
      };
    });

    const signals = buildSignals({
      price: price, ma5: ma5, ma10: ma10, ma20: ma20, ma60: ma60,
      macd: macd, rsi: rsi, kdj: kdj, boll: boll, volume: volume, dowTrend: trend,
    });

    const t = {
      ok: true,
      rows: rows,
      price: price,
      bars: n,
      fromDate: rows[0].date,
      toDate: rows[n - 1].date,
      ma5: ma5, ma10: ma10, ma20: ma20, ma60: ma60,
      ma5Series: ma5Arr, ma10Series: ma10Arr, ma20Series: ma20Arr, ma60Series: ma60Arr,
      macd: macd,
      rsi: rsi,
      kdj: kdj,
      boll: boll,
      atr: { value: atr, pct: atrPct },
      volume: volume,
      zigPct: zigPct,
      pivots: pivots,
      highs: highs,
      lows: lows,
      lastHigh: lastHigh,
      lastLow: lastLow,
      hh: hh,
      hl: hl,
      dow: {
        trend: trend,
        label: dowLabel,
        tone: trend === 'up' ? 'up' : trend === 'down' ? 'down' : 'flat',
        sub: dowSub,
        qualifier: dowQualifier,
        summary: dowSummary,
        hh: hh,
        hl: hl,
        lastHigh: lastHigh,
        prevHigh: prevHigh,
        lastLow: lastLow,
        prevLow: prevLow,
      },
      wave: {
        label: waveLabel,
        tone: waveTone,
        position: wavePosition,
        ruleNote: ruleNote,
        upLegs: upLegs,
        downLegs: downLegs,
        points: points,
        fib: fib,
      },
      levels: levels,
      signals: signals,
    };
    return t;
  }

  function fmtVolume(v) {
    if (!isNum(v)) return '—';
    const n = Number(v);
    if (Math.abs(n) >= 100000000) return (n / 100000000).toFixed(2) + '亿';
    if (Math.abs(n) >= 10000) return (n / 10000).toFixed(2) + '万';
    return n.toFixed(0);
  }

  function buildFactorMap(t, quote) {
    if (!t || !t.ok) return { ok: false, factors: [] };
    const rows = t.rows || [];
    const n = rows.length;
    const closes = rows.map(function (r) { return r.close; });
    const price = t.price;
    const prevClose = quote && isNum(quote.prev_close) ? Number(quote.prev_close) : (n > 1 ? closes[n - 2] : null);
    const changePct = quote && isNum(quote.change_pct) ? Number(quote.change_pct) : (prevClose ? (price / prevClose - 1) * 100 : null);
    function changeSince(days) {
      const idx = n - 1 - days;
      if (idx < 0 || !closes[idx]) return null;
      return (price / closes[idx] - 1) * 100;
    }
    const recent = rows.slice(-60);
    let lowRow = recent[0];
    let highRow = recent[0];
    recent.forEach(function (r) {
      if (r.close < lowRow.close) lowRow = r;
      if (r.close > highRow.close) highRow = r;
    });
    const low60 = lowRow.close;
    const high60 = highRow.close;
    const pos60 = high60 > low60 ? ((price - low60) / (high60 - low60)) * 100 : null;
    const distHigh = high60 ? (price / high60 - 1) * 100 : null;
    const distLow = low60 ? (price / low60 - 1) * 100 : null;
    const maOrder = isNum(t.ma5) && isNum(t.ma10) && isNum(t.ma20) && isNum(t.ma60)
      ? (t.ma5 > t.ma10 && t.ma10 > t.ma20 && t.ma20 > t.ma60 ? '多头排列（MA5 > MA10 > MA20 > MA60）'
        : t.ma5 < t.ma10 && t.ma10 < t.ma20 && t.ma20 < t.ma60 ? '空头排列（MA5 < MA10 < MA20 < MA60）' : '均线交织，未形成单边排列')
      : '均线数据不足';
    const maPosition = isNum(t.ma20) && isNum(t.ma60)
      ? 'MA20 ' + (price >= t.ma20 ? '上方' : '下方') + ' · MA60 ' + (price >= t.ma60 ? '上方' : '下方')
      : '均线数据不足';
    const volUnit = quote && quote.volume_unit ? String(quote.volume_unit) : '手';
    const volRatio = t.volume && isNum(t.volume.ratio) ? t.volume.ratio : null;
    const vol5to20 = t.volume && isNum(t.volume.avg5) && isNum(t.volume.avg20) && t.volume.avg20
      ? t.volume.avg5 / t.volume.avg20 : null;
    const volRel = (String(t.dow.summary || '').split('；量价：').pop() || '量能数据不足').replace(/[。.]+$/, '');
    const volTone = volRel.indexOf('放量上涨') >= 0 ? 'up' : volRel.indexOf('放量下跌') >= 0 ? 'down' : 'flat';

    const prevHigh = t.dow.prevHigh || null;
    const prevLow = t.dow.prevLow || null;
    const highText = t.dow.lastHigh
      ? (prevHigh ? mmdd(prevHigh.date) + ' ' + pstr(prevHigh.price) + ' → ' + mmdd(t.dow.lastHigh.date) + ' ' + pstr(t.dow.lastHigh.price)
        : mmdd(t.dow.lastHigh.date) + ' ' + pstr(t.dow.lastHigh.price))
      : '样本不足';
    const lowText = t.dow.lastLow
      ? (prevLow ? mmdd(prevLow.date) + ' ' + pstr(prevLow.price) + ' → ' + mmdd(t.dow.lastLow.date) + ' ' + pstr(t.dow.lastLow.price)
        : mmdd(t.dow.lastLow.date) + ' ' + pstr(t.dow.lastLow.price))
      : '样本不足';
    const hhText = t.dow.hh === true ? '高点抬高 HH' : t.dow.hh === false ? '高点降低 LH' : '高点样本不足';
    const hlText = t.dow.hl === true ? '低点抬高 HL' : t.dow.hl === false ? '低点降低 LL' : '低点样本不足';
    const pointSeq = (t.wave.points || []).slice(-3).map(function (p) {
      return p.label + ' ' + p.typeLabel + ' ' + mmdd(p.date) + ' ' + pstr(p.price);
    }).join(' → ') || '波段点样本不足';

    const fib = t.wave.fib;
    const fibText = fib ? fib.zone + '（' + (fib.ratio * 100).toFixed(1) + '% 位置）' : '历史数据不足';
    const bollPos = t.boll && isNum(t.boll.pos) ? t.boll.pos : null;
    const bollLabel = bollPos === null ? '数据不足'
      : bollPos > 1 ? '上轨上方' : bollPos < 0 ? '下轨下方' : bollPos >= 0.5 ? '中轨与上轨之间' : '中轨与下轨之间';

    const s1 = t.levels.supports[0] || null;
    const r1 = t.levels.resistances[0] || null;
    const s1Text = s1 ? 'S1 ' + pstr(s1.price) + '（' + pct((s1.price / price - 1) * 100) + '）' : '暂无近端支撑';
    const r1Text = r1 ? 'R1 ' + pstr(r1.price) + '（' + pct((r1.price / price - 1) * 100) + '）' : '暂无近端压力';
    let keyLevel = '关键位样本不足';
    if (t.dow.trend === 'up' && t.dow.lastLow) {
      keyLevel = '跌破 ' + pstr(t.dow.lastLow.price) + '（' + mmdd(t.dow.lastLow.date) + '）→ 上升结构失效，需要重划';
    } else if (t.dow.trend === 'down' && t.dow.lastHigh) {
      keyLevel = '站上 ' + pstr(t.dow.lastHigh.price) + '（' + mmdd(t.dow.lastHigh.date) + '）→ 下降结构失效，需要重划';
    } else if (t.dow.lastHigh && t.dow.lastLow) {
      keyLevel = '上沿 ' + pstr(t.dow.lastHigh.price) + ' / 下沿 ' + pstr(t.dow.lastLow.price) + '，突破或跌破后再看新结构';
    }

    const factors = [
      {
        key: 'price', no: '01', title: '价格', en: 'Price',
        tone: isNum(changePct) && changePct < 0 ? 'down' : 'up',
        headline: pstr(price), badge: isNum(changePct) ? pct(changePct) : '—',
        rows: [
          { label: '近5日 / 20日 / 60日涨跌', value: pct(changeSince(5)) + ' / ' + pct(changeSince(20)) + ' / ' + pct(changeSince(60)) },
          { label: '短期均线', value: 'MA5 ' + pstr(t.ma5) + ' · MA10 ' + pstr(t.ma10) },
          { label: '中长期均线', value: 'MA20 ' + pstr(t.ma20) + ' · MA60 ' + pstr(t.ma60) },
          { label: '现价位置 / 均线排列', value: maPosition + ' · ' + maOrder },
        ],
        ask: '现价在均线哪一侧？涨跌幅和所处位置配不配合？',
      },
      {
        key: 'volume', no: '02', title: '成交量', en: 'Volume',
        tone: volTone,
        headline: '量比 ' + (isNum(volRatio) ? volRatio.toFixed(2) : '—'), badge: volRel,
        rows: [
          { label: '今日成交量（' + volUnit + '）', value: fmtVolume(t.volume.latest) + ' ' + volUnit },
          { label: '5日均量 / 20日均量', value: fmtVolume(t.volume.avg5) + ' / ' + fmtVolume(t.volume.avg20) + ' ' + volUnit },
          { label: '5日 / 20日量能比', value: isNum(vol5to20) ? vol5to20.toFixed(2) + ' 倍' : '—' },
          { label: '量价关系', value: volRel },
        ],
        ask: '今天是放量还是缩量？成交量和价格是同向还是背离？',
      },
      {
        key: 'pattern', no: '03', title: '形态', en: 'Pattern',
        tone: t.dow.tone,
        headline: t.dow.label, badge: t.dow.sub,
        rows: [
          { label: '近期高点', value: highText + '（' + hhText + '）' },
          { label: '近期低点', value: lowText + '（' + hlText + '）' },
          { label: '均线形态', value: maOrder },
          { label: '最近波段点', value: pointSeq },
        ],
        ask: '高点和低点是同步抬高还是同步降低？有没有突破或跌破前一个波段点？',
      },
      {
        key: 'position', no: '04', title: '位置', en: 'Position',
        tone: 'flat',
        headline: '60日区间 ' + (isNum(pos60) ? pos60.toFixed(0) + '%' : '—'),
        badge: '距高 ' + pct(distHigh) + ' · 距低 ' + pct(distLow),
        rows: [
          { label: '60日低点 → 高点', value: pstr(low60) + '（' + mmdd(lowRow.date) + '）→ ' + pstr(high60) + '（' + mmdd(highRow.date) + '）' },
          { label: '距60日高 / 距60日低', value: pct(distHigh) + ' / ' + pct(distLow) },
          { label: '斐波那契回撤', value: fibText },
          { label: '布林带位置', value: bollPos === null ? '数据不足' : '%B ' + (bollPos * 100).toFixed(0) + '% · ' + bollLabel },
        ],
        ask: '现价在60日区间里是高是低？离黄金分割位和前高前低各有多远？',
      },
      {
        key: 'structure', no: '05', title: '结构', en: 'Structure',
        tone: t.wave.tone,
        headline: t.wave.label, badge: '自动 ' + t.wave.upLegs + ' 段上升 / ' + t.wave.downLegs + ' 段回调',
        rows: [
          { label: '道氏高低点结构', value: hhText + ' · ' + hlText },
          { label: '关键观察位', value: keyLevel },
          { label: '近端支撑 / 压力', value: s1Text + ' / ' + r1Text },
          { label: '自动波段划分', value: '近 ' + t.bars + ' 个交易日 · ' + t.pivots.length + ' 个转折点（ZigZag ' + t.zigPct + '%）' },
        ],
        ask: '当前结构的关键低点、高点在哪？跌破或站上后，原来的浪型要不要重新划分？',
      },
    ];
    return { ok: true, factors: factors };
  }

  const api = { calcTechnical: calcTechnical, buildFactorMap: buildFactorMap, zigzagPivots: zigzagPivots, smaSeries: smaSeries, emaSeries: emaSeries };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ZhTechnical = api;
})(typeof window !== 'undefined' ? window : globalThis);
