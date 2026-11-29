import { memo, useMemo, useState } from 'react';
import { formatUsefulGodFunctions, type BaziChartResult } from 'mingyu-core/bazi';
import {
  getBaziDitiansuiAdvice,
  getBaziQiongtongAdvice,
  getBaziZipingPatternAdvice,
} from 'mingyu-core/classics';
import { formatBaziDecisionDetails } from '@/lib/bazi-decision-details';
import { useMetaphysicsTermModal } from '@/components/TermExplanationModal';
import {
  formatAvoidGodPrioritySummary,
  formatBaziDate,
  formatGender,
  formatUsefulGodPrioritySummary,
} from '../ResultPage.helpers';

type ParsedDecisionItem = {
  label: string;
  status?: 'pass' | 'fail' | 'pending';
  statusText?: string;
  body: string;
};

function parseDecisionLine(line: string): ParsedDecisionItem {
  const colonIdx = line.search(/[：:]/);
  if (colonIdx === -1) {
    return { label: '说明', body: line.trim() };
  }
  const rawHead = line.slice(0, colonIdx).trim();
  const body = line.slice(colonIdx + 1).trim();
  const statusMatch = /^(.+?)[（(]([^）)]+)[）)]$/.exec(rawHead);
  if (statusMatch) {
    const label = statusMatch[1].trim();
    const statusText = statusMatch[2].trim();
    const status: ParsedDecisionItem['status'] =
      statusText === '满足' || statusText === '成立' || statusText === '已提供'
        ? 'pass'
        : statusText === '不满足' || statusText === '破格'
          ? 'fail'
          : 'pending';
    return { label, status, statusText, body };
  }
  return { label: rawHead, body };
}

/**
 * 方案 A 八字解读卡：
 * 1. 总断 + 四枚高对比核心指标卡（旺衰 / 命格 / 取用 / 所忌）
 * 2. 推演依据带状态徽标并默认折叠，消除调试日志感
 * 3. 典籍参考（穷通宝鉴 / 滴天髓 / 子平真诠）改为单卡 Tab 切换
 */
export const BaziReadingPanel = memo(function BaziReadingPanel(props: {
  result: BaziChartResult;
  name: string;
}) {
  const { result, name } = props;
  const { openTerm } = useMetaphysicsTermModal();

  const dayMasterGan = result.dayMaster?.gan || result.pillars.day?.gan;
  const monthBranchZhi = result.pillars.month?.zhi;

  const qiongtongAdvice = useMemo(() => {
    if (!dayMasterGan || !monthBranchZhi) return undefined;
    return getBaziQiongtongAdvice(dayMasterGan, monthBranchZhi);
  }, [dayMasterGan, monthBranchZhi]);

  const ditiansuiAdvice = useMemo(() => {
    if (!dayMasterGan) return undefined;
    return getBaziDitiansuiAdvice(dayMasterGan);
  }, [dayMasterGan]);

  const zipingAdvice = useMemo(() => {
    const pattern = result.analysis.mingGe.pattern;
    if (!pattern) return undefined;
    return getBaziZipingPatternAdvice(pattern);
  }, [result.analysis.mingGe.pattern]);

  const functionalUse = useMemo(
    () => formatUsefulGodFunctions(result.analysis.usefulGod),
    [result.analysis.usefulGod],
  );
  const decisionItems = useMemo(
    () => formatBaziDecisionDetails(result).map(parseDecisionLine),
    [result],
  );
  const transformation = result.analysis.mingGe.transformation;
  const primaryUsefulWuxing =
    result.analysis.usefulGod.incrementStatus === '待判'
      ? undefined
      : result.analysis.usefulGod.primaryFavorableWuxing ||
        result.analysis.usefulGod.favorableWuxing?.[0];
  const primaryAvoidWuxing =
    result.analysis.usefulGod.incrementStatus === '待判'
      ? undefined
      : result.analysis.usefulGod.primaryUnfavorableWuxing ||
        result.analysis.usefulGod.unfavorableWuxing?.[0];
  const displayedUsefulWuxing =
    transformation?.status === '成化' ? transformation.element : primaryUsefulWuxing;

  const books = useMemo(() => {
    const list: Array<{
      key: string;
      badge: string;
      title: string;
      verse?: string;
      verseLink?: string;
      lines: string[];
    }> = [];
    if (qiongtongAdvice) {
      const lines = [`【调候要领】${qiongtongAdvice.modernExplanation}`];
      if (qiongtongAdvice.primaryGods?.length) {
        lines.push(`【条文取用候选】${qiongtongAdvice.primaryGods.join('、')}`);
      }
      if (qiongtongAdvice.taboos?.length) {
        lines.push(`【条文所忌】${qiongtongAdvice.taboos.join('、')}`);
      }
      list.push({
        key: 'qiongtong',
        badge: '穷通宝鉴',
        title: `${dayMasterGan}日主生于${monthBranchZhi}月 · 调候参考`,
        verse: qiongtongAdvice.classicVerse,
        verseLink:
          'https://zh.wikisource.org/w/index.php?title=穷通宝鉴&oldid=2294674',
        lines,
      });
    }
    if (ditiansuiAdvice) {
      list.push({
        key: 'ditiansui',
        badge: '滴天髓',
        title: `${dayMasterGan}${ditiansuiAdvice.wuxing} · 日干体象`,
        verse: ditiansuiAdvice.verse,
        lines: [
          `【体象概述】${ditiansuiAdvice.nature}`,
          `【条件释义】${ditiansuiAdvice.modernAdvice}`,
        ],
      });
    }
    if (zipingAdvice) {
      const lines = [
        `【格局要义】${zipingAdvice.rule}`,
        `【现代解析】${zipingAdvice.modernAdvice}`,
      ];
      if (zipingAdvice.taboos?.length) {
        lines.push(`【破格防范】${zipingAdvice.taboos.join('、')}`);
      }
      list.push({
        key: 'ziping',
        badge: '子平真诠',
        title:
          (result.analysis.mingGe.pattern === zipingAdvice.pattern
            ? zipingAdvice.pattern
            : `${result.analysis.mingGe.pattern} · 参照${zipingAdvice.pattern}`) +
          ' · 格局精义',
        verse: zipingAdvice.verse || undefined,
        lines,
      });
    }
    return list;
  }, [dayMasterGan, ditiansuiAdvice, monthBranchZhi, qiongtongAdvice, result.analysis.mingGe.pattern, zipingAdvice]);

  const [activeBookKey, setActiveBookKey] = useState<string>(() => books[0]?.key ?? 'qiongtong');
  const activeBook = books.find((item) => item.key === activeBookKey) ?? books[0];

  const passCount = decisionItems.filter((item) => item.status === 'pass').length;
  const failCount = decisionItems.filter((item) => item.status === 'fail').length;

  return (
    <section className="bazi-a-reading" aria-label="格局与喜用解读">
      {/* 顶部总断 */}
      <div className="bazi-a-verdict">
        <div className="bazi-a-verdict__main">
          <h2>
            {result.analysis.dayMasterStrength.status}
            <span className="bazi-a-dot">·</span>
            {result.analysis.mingGe.pattern || '格局待定'}
            {transformation?.status === '成化' ? (
              <>
                <span className="bazi-a-dot">·</span>化{transformation.element}
              </>
            ) : null}
          </h2>
          <p className="bazi-a-verdict__meta">
            {name} · {formatGender(result.gender)} · {formatBaziDate(result)}
            {result.timing?.enabled ? ' · 真太阳时校正' : ''}
          </p>
        </div>
        <div className="bazi-a-verdict__pills">
          <span className="bazi-a-pill is-use">
            喜用 <strong>{displayedUsefulWuxing || '待判'}</strong>
          </span>
          <span className="bazi-a-pill is-avoid">
            所忌 <strong>{primaryAvoidWuxing || '待判'}</strong>
          </span>
        </div>
      </div>

      {/* 四枚核心指标卡 */}
      <div className="bazi-a-stats">
        <button
          type="button"
          className="bazi-a-stat is-accent"
          onClick={() => openTerm('身旺')}
        >
          <span className="bazi-a-stat__label">旺衰</span>
          <strong className="bazi-a-stat__value">{result.analysis.dayMasterStrength.status}</strong>
          <small className="bazi-a-stat__desc">
            {result.isThreePillars
              ? '月令与根气按候选分别核对'
              : `月令${result.analysis.dayMasterStrength.details.seasonalEffect} · ${
                  result.analysis.dayMasterStrength.details.hasRoot ? '有根' : '无根'
                }`}
          </small>
        </button>

        <button
          type="button"
          className="bazi-a-stat"
          onClick={() => openTerm(result.analysis.mingGe.pattern || '格局')}
        >
          <span className="bazi-a-stat__label">命格</span>
          <strong className="bazi-a-stat__value">{result.analysis.mingGe.pattern || '待定'}</strong>
          <small className="bazi-a-stat__desc">
            {result.analysis.mingGe.isSpecial ? '特殊格局' : '月令取格'}
          </small>
        </button>

        <button
          type="button"
          className="bazi-a-stat is-use"
          onClick={() => displayedUsefulWuxing && openTerm(displayedUsefulWuxing)}
        >
          <span className="bazi-a-stat__label">取用</span>
          <strong className="bazi-a-stat__value">
            {transformation?.status === '成化'
              ? `化神${transformation.element}`
              : primaryUsefulWuxing || '待判'}
          </strong>
          <small className="bazi-a-stat__desc">
            {transformation?.status === '成化'
              ? `原日主十神：${result.analysis.usefulGod.primaryUseful || result.analysis.usefulGod.useful || '待定'}`
              : formatUsefulGodPrioritySummary(result)}
          </small>
        </button>

        <button
          type="button"
          className="bazi-a-stat is-avoid"
          onClick={() => primaryAvoidWuxing && openTerm(primaryAvoidWuxing)}
        >
          <span className="bazi-a-stat__label">所忌</span>
          <strong className="bazi-a-stat__value">{primaryAvoidWuxing || '待判'}</strong>
          <small className="bazi-a-stat__desc">{formatAvoidGodPrioritySummary(result)}</small>
        </button>
      </div>

      {/* 天干取用作用（简明条） */}
      {functionalUse.length ? (
        <div className="bazi-a-func">
          <h3>天干取用作用</h3>
          <ul>
            {functionalUse.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 推演依据：带状态徽标 + 默认折叠，彻底消除调试日志刷屏感 */}
      {decisionItems.length ? (
        <details className="bazi-a-details">
          <summary>
            <span className="bazi-a-details__title">查看详细推演依据（{decisionItems.length} 条）</span>
            <span className="bazi-a-details__counts">
              {passCount > 0 ? <em className="is-pass">满足 {passCount}</em> : null}
              {failCount > 0 ? <em className="is-fail">不满足 {failCount}</em> : null}
              <span className="bazi-a-details__toggle">展开 ▾</span>
            </span>
          </summary>
          <ul className="bazi-a-rule-list">
            {decisionItems.map((item, idx) => (
              <li key={`${item.label}-${idx}`} className="bazi-a-rule-item">
                <div className="bazi-a-rule-head">
                  <span className="bazi-a-rule-label">{item.label}</span>
                  {item.statusText ? (
                    <span className={`bazi-a-rule-badge is-${item.status ?? 'pending'}`}>
                      {item.status === 'pass' ? '✓ ' : item.status === 'fail' ? '✕ ' : '○ '}
                      {item.statusText}
                    </span>
                  ) : null}
                </div>
                <p>{item.body}</p>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {/* 古籍典籍参考：单卡 Tab 切换 */}
      {books.length && activeBook ? (
        <div className="bazi-a-classics">
          <div className="bazi-a-classics__tabs" role="tablist" aria-label="古籍典籍参考">
            {books.map((book) => (
              <button
                key={book.key}
                type="button"
                role="tab"
                aria-selected={activeBook.key === book.key}
                className={activeBook.key === book.key ? 'is-active' : ''}
                onClick={() => setActiveBookKey(book.key)}
              >
                {book.badge}
              </button>
            ))}
          </div>
          <div className="bazi-a-classics__panel" role="tabpanel">
            <div className="bazi-a-classics__title">
              <strong>{activeBook.title}</strong>
              {activeBook.verseLink ? (
                <a href={activeBook.verseLink} target="_blank" rel="noopener noreferrer">
                  查看原文 ↗
                </a>
              ) : null}
            </div>
            {activeBook.verse ? (
              <blockquote className="bazi-a-classics__verse">{activeBook.verse}</blockquote>
            ) : null}
            <div className="bazi-a-classics__lines">
              {activeBook.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
});
