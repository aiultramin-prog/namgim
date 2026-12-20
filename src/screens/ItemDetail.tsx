/** 물건 상세: 결과 · 가격별 예상수익 · 원가 구성 · 판매 · 묶음 · 이력 */
import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLedger } from '../app/ledger';
import { SheetFrame, useUI } from '../app/ui';
import { back, go } from '../app/router';
import { Icon } from '../ui/Icon';
import { AsyncButton, Empty, Gauge, Money, PhotoTile, Seg, SmallMoney, StatusPill, errorMessage, pctText } from '../ui/kit';
import { channelCosts, simulateSale, type ItemCalc } from '../domain/calc';
import { daysBetween, fmtDate, todayISO } from '../domain/dates';
import { fmtNum } from '../domain/money';
import { COST_LABEL, type Item, type ItemStatus } from '../domain/types';
import { compressPhoto, usePhotoUrl } from '../data/photos';
import { cancelSaleFlow, duplicateFlow, openAddCost, openAdjust, openEditItem, openReturn, openSell, undoToast } from '../sheets/item';

export function ItemScreen({ id }: { id: string }) {
  return (
    <div className="screen narrow">
      <ItemDetailView id={id} />
    </div>
  );
}

export function ItemDetailView({ id, embedded, onClose }: { id: string; embedded?: boolean; onClose?: () => void }) {
  const { calc, data, repo, catName } = useLedger();
  const ui = useUI();
  const c = calc.byId.get(id);
  const raw = data.items.find((x) => x.id === id);
  if (!c || !raw) {
    return (
      <>
        {!embedded ? <BackBar /> : null}
        <Empty icon="search" title="물건을 찾을 수 없어요" body="삭제되었거나 다른 장부의 물건이에요.">
          <button className="btn soft sm" onClick={() => go('/stock')}>
            재고로
          </button>
        </Empty>
      </>
    );
  }
  const it = c.item;
  const deleted = !!it.deletedAt;
  const lot = it.lotId ? calc.lots.get(it.lotId) ?? null : null;

  const del = async () => {
    const ok = await ui.confirm({
      title: '휴지통으로 옮길까요?',
      body: lot ? '이 물건만 옮겨요. 묶음 원가 배분은 그대로 유지돼요.' : '휴지통에서 언제든 복원할 수 있어요.',
      ok: '휴지통으로',
      danger: true,
    });
    if (!ok) return;
    try {
      const { batchId } = await repo.deleteItem(it.id, it.rev);
      undoToast(ui, repo, '휴지통으로 옮겼어요', batchId);
      if (embedded) onClose?.();
      else back('/stock');
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };

  const more = () =>
    ui.openSheet(({ close }) => (
      <SheetFrame title={it.name} small>
        <div className="sheet-body">
          <div className="list">
            <ActionRow icon="edit" label="정보 수정" run={() => (close(), openEditItem(ui, it))} />
            <ActionRow icon="copy" label="복제 (같은 물건 하나 더)" run={() => (close(), duplicateFlow(ui, repo, it))} />
            {!c.sold ? <ActionRow icon="receipt" label="비용 추가" run={() => (close(), openAddCost(ui, it))} /> : null}
            {!c.sold && !lot ? <ActionRow icon="gift" label="사은품·구성품 연결" run={() => (close(), openAddMember(ui, it))} /> : null}
            {lot ? <ActionRow icon="layers" label="묶음 보기" run={() => (close(), go(`/lot/${lot.lot.id}`))} /> : null}
            {c.sold ? <ActionRow icon="edit" label="판매 수정" run={() => (close(), openSell(ui, { itemId: it.id, edit: true }))} /> : null}
            {c.sold ? <ActionRow icon="minus" label="판매 후 조정 (부분 환불)" run={() => (close(), openAdjust(ui, it))} /> : null}
            {c.sold ? <ActionRow icon="undo" label="판매 취소" run={() => (close(), cancelSaleFlow(ui, repo, it))} /> : null}
            {c.sold ? <ActionRow icon="swap" label="실제 반품" run={() => (close(), openReturn(ui, it))} /> : null}
            <ActionRow icon="trash" label="휴지통으로" danger run={() => (close(), del())} />
          </div>
        </div>
      </SheetFrame>
    ));

  return (
    <div className="detail">
      <header className="topbar">
        {embedded ? (
          <button className="icon-btn back-btn" onClick={onClose} aria-label="패널 닫기">
            <Icon name="close" />
          </button>
        ) : (
          <button className="icon-btn back-btn" onClick={() => back('/stock')} aria-label="뒤로">
            <Icon name="back" />
          </button>
        )}
        <span className="code">{it.code}</span>
        <div className="row" style={{ gap: 2 }}>
          {embedded ? (
            <button className="icon-btn" onClick={() => go(`/item/${it.id}`)} aria-label="전체 화면">
              <Icon name="arrowUpRight" size={20} />
            </button>
          ) : null}
          {!deleted ? (
            <button className="icon-btn" onClick={more} aria-label="더보기">
              <Icon name="dots" />
            </button>
          ) : null}
        </div>
      </header>

      {deleted ? (
        <div className="banner loss">
          <Icon name="trash" size={18} />
          <span className="grow">휴지통에 있는 물건이에요. 계산에서 빠져 있어요.</span>
          <button
            className="btn xs soft"
            onClick={() =>
              repo
                .restoreItem(it.id)
                .then(() => ui.toast('복원했어요'))
                .catch((e) => ui.toast(errorMessage(e), { kind: 'error' }))
            }
          >
            복원
          </button>
        </div>
      ) : null}

      <div className="detail-hero">
        <PhotoBlock item={it} disabled={deleted} />
        <div>
          <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
            <StatusPill status={it.status} />
            {it.usage === 'personal' ? <span className="pill accent">실사용</span> : null}
            {c.stale ? <span className="pill warn">장기재고 {c.heldDays}일</span> : null}
            {it.lotRole ? <span className="pill outline">{it.lotRole === 'main' ? '본체' : it.lotRole === 'gift' ? '사은품' : '구성품'}</span> : null}
            <span className="pill outline">{catName(it.categoryId)}</span>
          </div>
          <h1 className="detail-title">{it.name}</h1>
          <div className="detail-sub">{[it.spec, it.storage, it.color, it.condition].filter(Boolean).join(' · ') || '상세 정보 없음'}</div>
        </div>
      </div>

      {!c.sold && !deleted ? (
        <div style={{ marginTop: 16 }}>
          <Seg<Exclude<ItemStatus, 'sold'>>
            value={it.status as Exclude<ItemStatus, 'sold'>}
            onChange={(v) =>
              repo
                .setStatus(it.id, it.rev, v)
                .then(({ batchId }) => undoToast(ui, repo, v === 'listed' ? '판매중으로 바꿨어요' : v === 'reserved' ? '예약중으로 바꿨어요' : '보유로 바꿨어요', batchId))
                .catch((e) => ui.toast(errorMessage(e), { kind: 'error' }))
            }
            options={[
              ['stock', '보유'],
              ['listed', '판매중'],
              ['reserved', '예약중'],
            ]}
          />
        </div>
      ) : null}

      <ResultCard c={c} />

      {!deleted ? (
        <div className="btn-row" style={{ marginTop: 12 }}>
          {c.sold ? (
            <>
              <button className="btn soft" onClick={() => openSell(ui, { itemId: it.id, edit: true })}>
                <Icon name="edit" size={18} /> 판매 수정
              </button>
              <button className="btn soft" onClick={() => cancelSaleFlow(ui, repo, it)}>
                <Icon name="undo" size={18} /> 판매 취소
              </button>
            </>
          ) : (
            <>
              <button className="btn primary" onClick={() => openSell(ui, { itemId: it.id })}>
                <Icon name="tag" size={18} /> 판매 기록
              </button>
              <button className="btn soft" onClick={() => openEditItem(ui, it)}>
                <Icon name="edit" size={18} /> 수정
              </button>
            </>
          )}
        </div>
      ) : null}

      {!c.sold && !deleted ? <Simulator c={c} /> : null}

      <CostCard c={c} disabled={deleted} />

      {c.sold ? <SaleCard c={c} /> : null}

      {lot ? (
        <section className="section">
          <div className="section-head">
            <h2>묶음 · {lot.lot.name}</h2>
            <button className="link" onClick={() => go(`/lot/${lot.lot.id}`)}>
              {lot.lot.code}
              <Icon name="chevron" size={14} stroke={2.2} />
            </button>
          </div>
          <button className="card tap block-btn" onClick={() => go(`/lot/${lot.lot.id}`)}>
            <div className="between" style={{ marginBottom: 10 }}>
              <span className="muted" style={{ fontSize: 13, fontWeight: 600 }}>
                회수 {Math.round(lot.progress * 100)}% · {lot.soldCount}/{lot.members.length}개 판매
              </span>
              {lot.locked ? (
                <span className="pill outline">
                  <Icon name="lock" size={12} /> 배분 잠금
                </span>
              ) : null}
            </div>
            <Gauge value={lot.progress} />
            <div className="between" style={{ marginTop: 10, fontSize: 13.5 }}>
              <span>
                회수 <Money value={lot.recovered} unit />
              </span>
              <span className={lot.surplus ? 'gain' : ''}>
                {lot.surplus ? (
                  <>
                    원금 넘김 <Money value={lot.surplus} unit />
                  </>
                ) : (
                  <>
                    미회수 <Money value={lot.unrecovered} unit />
                  </>
                )}
              </span>
            </div>
            {it.lotRole === 'main' && c.bodyFelt !== null && c.linkedProfit !== 0 ? (
              <div className="felt-note">
                <span>본체 체감가</span>
                <b>
                  <Money value={c.bodyFelt} unit />
                </b>
                <small>
                  본체 원가 {fmtNum(c.totalCost)}원 − 구성품 확정수익 {fmtNum(c.linkedProfit)}원. 표시용이라 수익 합계에는 다시 더하지 않아요.
                </small>
              </div>
            ) : null}
          </button>
        </section>
      ) : null}

      {it.saleHistory.length ? (
        <section className="section">
          <div className="section-head">
            <h2>지난 판매</h2>
          </div>
          <div className="card">
            {it.saleHistory.map((h, i) => (
              <div className="timeline-row" key={i}>
                <span className="when">{fmtDate(h.endedAt.slice(0, 10))}</span>
                <span className="grow">
                  <b>{h.endKind === 'cancelled' ? '판매 취소' : '반품'}</b> · {fmtDate(h.date)} {h.channel ?? ''} <Money value={h.price} unit />
                  {h.endKind === 'returned' && h.keptCostIds?.length ? (
                    <span className="muted"> · 미환불 비용은 원가로 이동</span>
                  ) : null}
                  {h.reason ? <span className="muted"> · {h.reason}</span> : null}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2>정보</h2>
        </div>
        <div className="card">
          <Kv k="매입" v={`${fmtDate(it.buy.date, 'long')}${it.buy.source ? ` · ${it.buy.source}` : ''}`} />
          {it.usage === 'personal' && it.personalSince ? <Kv k="실사용 시작" v={fmtDate(it.personalSince, 'long')} /> : null}
          {it.serial ? <Kv k="일련번호" v={it.serial} mono /> : null}
          {it.prices.ask ? <Kv k="희망가" v={`${fmtNum(it.prices.ask)}원`} /> : null}
          {it.prices.floor ? <Kv k="최저가" v={`${fmtNum(it.prices.floor)}원`} /> : null}
          {it.expectedSellCost ? <Kv k="예상 판매 비용" v={`${fmtNum(it.expectedSellCost)}원`} /> : null}
          {it.url ? (
            <div className="kv-row">
              <span className="k">링크</span>
              <a className="v link-text ellipsis" href={it.url} target="_blank" rel="noreferrer noopener">
                {it.url.replace(/^https?:\/\//, '')}
              </a>
            </div>
          ) : null}
          {it.legacyId ? <Kv k="v1 번호" v={it.legacyId} mono /> : null}
          {it.capture?.source ? <Kv k="등록 경로" v={it.capture.source === 'link' ? 'AI 링크' : it.capture.source === 'paste' ? 'AI 붙여넣기' : it.capture.source} /> : null}
          {it.memo ? <div className="memo">{it.memo}</div> : null}
        </div>
      </section>

      <History id={it.id} />
    </div>
  );
}

function BackBar() {
  return (
    <header className="topbar">
      <button className="icon-btn back-btn" onClick={() => back('/stock')} aria-label="뒤로">
        <Icon name="back" />
      </button>
    </header>
  );
}

function ActionRow({ icon, label, run, danger }: { icon: string; label: string; run: () => void; danger?: boolean }) {
  return (
    <button className={`list-row tap ${danger ? 'loss' : ''}`} onClick={run}>
      <span className="lead">
        <Icon name={icon} size={20} />
      </span>
      <span className="t grow">{label}</span>
    </button>
  );
}

function Kv({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="kv-row">
      <span className="k">{k}</span>
      <span className={`v ${mono ? 'mono' : ''}`}>{v}</span>
    </div>
  );
}

function PhotoBlock({ item, disabled }: { item: Item; disabled?: boolean }) {
  const { db, repo } = useLedger();
  const ui = useUI();
  const full = usePhotoUrl(db, item.photoId, 'full');
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const p = await compressPhoto(f);
      await repo.setPhoto(item.id, item.rev, p);
      ui.toast('대표 사진을 저장했어요');
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const remove = async () => {
    if (!(await ui.confirm({ title: '대표 사진을 지울까요?', ok: '지우기', danger: true }))) return;
    try {
      await repo.removePhoto(item.id, item.rev);
      ui.toast('사진을 지웠어요');
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };
  return (
    <div className="detail-photo photo-card" style={{ animation: 'none' }}>
      {full ? (
        <div className="ph big-ph">
          <img src={full} alt={item.name} />
        </div>
      ) : (
        <div className="big-ph-wrap">
          <PhotoTile item={item} />
        </div>
      )}
      {!disabled ? (
        <div className="change row" style={{ gap: 6 }}>
          {item.photoId ? (
            <button className="btn xs glass" onClick={remove} aria-label="사진 지우기">
              <Icon name="trash" size={16} />
            </button>
          ) : null}
          <button className="btn xs glass" onClick={() => input.current?.click()} disabled={busy}>
            {busy ? <span className="spinner" /> : <Icon name="camera" size={16} />}
            {item.photoId ? '바꾸기' : '사진 등록'}
          </button>
        </div>
      ) : null}
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />
    </div>
  );
}

function ResultCard({ c }: { c: ItemCalc }) {
  const it = c.item;
  if (c.sold) {
    return (
      <div className="big-result" style={{ marginTop: 16 }}>
        <div className="label">판매 수익</div>
        <div className={`v num ${c.profit > 0 ? 'gain' : c.profit < 0 ? 'loss' : ''}`}>
          <Money value={c.profit} signed />
          <span className="unit">원</span>
        </div>
        <div className="meta">
          <span>수익률 {pctText(c.roi)}</span>
          <span>마진 {pctText(c.margin)}</span>
          <span>{c.heldDays}일 만에 판매</span>
        </div>
        {c.totalCost === 0 ? <div className="field-hint">원가 0원 물건이라 수익률은 계산하지 않아요(사은품 등).</div> : null}
        {c.profit < 0 ? <div className="field-hint loss">손실 거래 — 통계에 손실로 반영돼요.</div> : null}
      </div>
    );
  }
  const personal = it.usage === 'personal';
  const since = it.personalSince ?? it.buy.date;
  const days = Math.max(1, daysBetween(since, todayISO()));
  return (
    <div className="big-result" style={{ marginTop: 16 }}>
      <div className="label">{personal ? '실사용 기기 원가' : '지금 원가'}</div>
      <div className="v num">
        <Money value={c.totalCost} />
        <span className="unit">원</span>
      </div>
      <div className="meta">
        <span className={c.stale ? 'warn' : ''}>{c.heldDays}일째 보유</span>
        {c.expectedProfit !== null ? (
          <span>
            예상 이익 <Money value={c.expectedProfit} signed tone="auto" />
          </span>
        ) : (
          <span className="faint">예상가 없음</span>
        )}
        {personal ? (
          <span>
            하루 <Money value={Math.round(c.totalCost / days)} />원 꼴
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** 가격별 예상수익 계산 */
function Simulator({ c }: { c: ItemCalc }) {
  const { data, calc } = useLedger();
  const it = c.item;
  const lot = it.lotId ? calc.lots.get(it.lotId) : null;
  const [ch, setCh] = useState<string>(data.channels[0]?.name ?? '');
  const [price, setPrice] = useState<number | null>(it.prices.ask ?? it.prices.expected ?? null);
  const channel = data.channels.find((x) => x.name === ch);
  const simAt = (p: number) => {
    const k = channelCosts(channel, p);
    return simulateSale(c, p, k.fee + k.shipping, lot);
  };
  const ladder = useMemo(() => {
    const base = it.prices.expected ?? it.prices.ask ?? (c.totalCost > 0 ? Math.round((c.totalCost * 1.15) / 10000) * 10000 : 0);
    const pts = new Map<number, string>();
    if (it.prices.floor) pts.set(it.prices.floor, '최저가');
    if (it.prices.expected) pts.set(it.prices.expected, '예상가');
    if (it.prices.ask) pts.set(it.prices.ask, '희망가');
    // 본전(비용 포함 손익 0)
    const k = channelCosts(channel, c.totalCost);
    const breakEven = Math.ceil((c.totalCost + k.shipping + (channel?.feeFixed ?? 0)) / (1 - (channel?.feeRate ?? 0) / 100) / 1000) * 1000;
    if (breakEven > 0) pts.set(breakEven, '본전');
    if (pts.size < 3 && base > 0) {
      pts.set(Math.round((base * 0.9) / 1000) * 1000, '−10%');
      pts.set(Math.round((base * 1.1) / 1000) * 1000, '+10%');
    }
    return [...pts.entries()].filter(([p]) => p > 0).sort((a, b) => a[0] - b[0]);
  }, [it.prices, c.totalCost, channel]);
  const sim = price !== null ? simAt(price) : null;
  return (
    <section className="section">
      <div className="section-head">
        <h2>이 가격이면?</h2>
      </div>
      <div className="card">
        <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          <div className="grow">
            <SmallMoney value={price} onChange={setPrice} placeholder="판매가" />
          </div>
          <select className="select sm" style={{ width: 120 }} value={ch} onChange={(e) => setCh(e.target.value)} aria-label="거래처">
            {data.channels.map((x) => (
              <option key={x.id} value={x.name}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
        {sim ? (
          <div className="sim-out">
            <div>
              <small>실수령</small>
              <b className="num">
                <Money value={sim.proceeds} />
              </b>
            </div>
            <div>
              <small>수익</small>
              <b className={`num ${sim.profit >= 0 ? 'gain' : 'loss'}`}>
                <Money value={sim.profit} signed />
              </b>
            </div>
            <div>
              <small>수익률</small>
              <b className="num">{pctText(sim.roi)}</b>
            </div>
          </div>
        ) : null}
        {ladder.length ? (
          <div style={{ marginTop: 8 }}>
            {ladder.map(([p, label]) => {
              const s = simAt(p);
              return (
                <button key={p} className={`ladder-row tap ${price === p ? 'on' : ''}`} onClick={() => setPrice(p)}>
                  <span className="k">{label}</span>
                  <span className="p num">{fmtNum(p)}원</span>
                  <span className={`num ${s.profit > 0 ? 'gain' : s.profit < 0 ? 'loss' : 'muted'}`} style={{ fontWeight: 700 }}>
                    <Money value={s.profit} signed />
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
        {channel && (channel.feeRate || channel.feeFixed || channel.defaultShipping) ? (
          <div className="field-hint">
            {channel.name}: 수수료 {channel.feeRate}%{channel.feeFixed ? ` + ${fmtNum(channel.feeFixed)}원` : ''}
            {channel.defaultShipping ? ` · 택배비 ${fmtNum(channel.defaultShipping)}원` : ''} 반영
          </div>
        ) : (
          <div className="field-hint">거래처 수수료·택배비는 설정에서 넣을 수 있어요.</div>
        )}
      </div>
    </section>
  );
}

function CostCard({ c, disabled }: { c: ItemCalc; disabled?: boolean }) {
  const { repo, calc } = useLedger();
  const ui = useUI();
  const it = c.item;
  const lot = it.lotId ? calc.lots.get(it.lotId) : null;
  const removeCost = async (costId: string) => {
    try {
      const { batchId } = await repo.removeCost(it.id, it.rev, costId);
      undoToast(ui, repo, '비용을 뺐어요', batchId);
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };
  return (
    <section className="section">
      <div className="section-head">
        <h2>원가 구성</h2>
        {!disabled ? (
          <button className="link" onClick={() => openAddCost(ui, it)}>
            <Icon name="plus" size={14} stroke={2.4} /> 비용 추가
          </button>
        ) : null}
      </div>
      <div className="card">
        {lot ? (
          <>
            <div className="kv-row">
              <span className="k">묶음 배분 ({lot.lot.code})</span>
              <span className="v">
                <Money value={c.allocPrice} unit />
              </span>
            </div>
            {c.allocShared ? (
              <div className="kv-row">
                <span className="k">공통 비용 배분</span>
                <span className="v">
                  <Money value={c.allocShared} unit />
                </span>
              </div>
            ) : null}
          </>
        ) : (
          <div className="kv-row">
            <span className="k">매입가</span>
            <span className="v">
              <Money value={it.buy.price} unit />
            </span>
          </div>
        )}
        {it.costs.map((x) => (
          <div className="kv-row" key={x.id}>
            <span className="k">
              {COST_LABEL[x.kind]}
              {x.memo ? <small className="faint"> · {x.memo}</small> : null}
            </span>
            <span className="v row" style={{ gap: 4 }}>
              <Money value={x.amount} unit />
              {!disabled ? (
                <button className="icon-btn xs-btn" onClick={() => removeCost(x.id)} aria-label={`${COST_LABEL[x.kind]} 빼기`}>
                  <Icon name="close" size={14} />
                </button>
              ) : null}
            </span>
          </div>
        ))}
        <div className="kv-row total">
          <span className="k">총원가</span>
          <span className="v">
            <Money value={c.totalCost} unit />
          </span>
        </div>
      </div>
    </section>
  );
}

function SaleCard({ c }: { c: ItemCalc }) {
  const it = c.item;
  const s = it.sale!;
  return (
    <section className="section">
      <div className="section-head">
        <h2>판매</h2>
        <span className="muted" style={{ fontSize: 13 }}>
          {fmtDate(s.date, 'long')}
          {s.channel ? ` · ${s.channel}` : ''}
        </span>
      </div>
      <div className="card">
        <div className="kv-row">
          <span className="k">판매가</span>
          <span className="v">
            <Money value={s.price} unit />
          </span>
        </div>
        {s.costs.map((x) => (
          <div className="kv-row" key={x.id}>
            <span className="k">{COST_LABEL[x.kind]}</span>
            <span className="v">
              <Money value={-x.amount} unit />
            </span>
          </div>
        ))}
        {s.adjustments.map((x) => (
          <div className="kv-row" key={x.id}>
            <span className="k">
              조정{x.memo ? ` · ${x.memo}` : ''} <small className="faint">{fmtDate(x.date)}</small>
            </span>
            <span className="v">
              <Money value={-x.amount} unit />
            </span>
          </div>
        ))}
        <div className="kv-row">
          <span className="k">실수령</span>
          <span className="v">
            <Money value={c.proceeds} unit />
          </span>
        </div>
        <div className="kv-row">
          <span className="k">− 총원가</span>
          <span className="v">
            <Money value={-c.totalCost} unit />
          </span>
        </div>
        <div className="kv-row total">
          <span className="k">수익</span>
          <span className="v">
            <Money value={c.profit} signed unit tone="auto" />
          </span>
        </div>
      </div>
    </section>
  );
}

function History({ id }: { id: string }) {
  const { repo } = useLedger();
  const ops = useLiveQuery(() => repo.opsFor(id), [repo, id]);
  const [all, setAll] = useState(false);
  if (!ops?.length) return null;
  const shown = all ? ops : ops.slice(0, 5);
  return (
    <section className="section">
      <div className="section-head">
        <h2>변경 기록</h2>
        <span className="faint" style={{ fontSize: 12 }}>
          {ops.length}건
        </span>
      </div>
      <div className="card">
        {shown.map((o) => (
          <div className="timeline-row" key={o.id}>
            <span className="when">
              {o.at.slice(2, 10).replace(/-/g, '.')} {o.at.slice(11, 16)}
            </span>
            <span className="grow">
              {o.label}
              {o.changed.length && o.kind === 'update' ? <span className="faint"> · {o.changed.slice(0, 4).map(fieldName).join(', ')}</span> : null}
            </span>
          </div>
        ))}
        {ops.length > 5 ? (
          <button className="btn ghost sm block" onClick={() => setAll(!all)}>
            {all ? '접기' : `모두 보기 (${ops.length})`}
          </button>
        ) : null}
      </div>
    </section>
  );
}

const FIELD: Record<string, string> = {
  status: '상태',
  sale: '판매',
  costs: '비용',
  prices: '가격',
  name: '이름',
  buy: '매입',
  photoId: '사진',
  saleHistory: '판매 이력',
  usage: '용도',
  memo: '메모',
  lotId: '묶음',
  lotRole: '묶음 역할',
  deletedAt: '삭제',
};
const fieldName = (k: string) => FIELD[k] ?? k;

// ───────────── 사은품·구성품 연결 ─────────────

export function openAddMember(ui: ReturnType<typeof useUI>, host: Item) {
  ui.openSheet(({ close }) => <AddMemberSheet close={close} host={host} />);
}

function AddMemberSheet({ close, host }: { close: () => void; host: Item }) {
  const { repo, data } = useLedger();
  const ui = useUI();
  const [name, setName] = useState('');
  const [role, setRole] = useState<'gift' | 'part'>('gift');
  const [cat, setCat] = useState('accessory');
  const [expected, setExpected] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!name.trim()) return setErr('이름을 입력해 주세요.');
    try {
      const { result, batchId } = await repo.addLotMember(host.id, { name, role, categoryId: cat, expected: expected ?? undefined });
      close();
      undoToast(ui, repo, `${result.code} 연결했어요 · 원가 0원`, batchId);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };
  return (
    <SheetFrame title="사은품·구성품 연결">
      <div className="sheet-body">
        <p className="field-hint" style={{ marginTop: 0, marginBottom: 14 }}>
          {host.name}와 같은 묶음으로 연결해요. 새 물건의 원가는 0원이고, 본체 원가는 바뀌지 않아요. 원가를 나누려면 묶음 화면에서 배분을 바꾸세요.
        </p>
        <div className="field">
          <Seg
            value={role}
            onChange={setRole}
            options={[
              ['gift', '사은품'],
              ['part', '구성품'],
            ]}
          />
        </div>
        <div className="field">
          <label>이름</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 매직 키보드" autoFocus />
        </div>
        <div className="field">
          <select className="select" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="분류">
            {data.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>예상 판매가</label>
          <SmallMoney value={expected} onChange={setExpected} />
        </div>
        {err ? <div className="field-error">{err}</div> : null}
      </div>
      <div className="sheet-foot">
        <AsyncButton onClick={save}>연결</AsyncButton>
      </div>
    </SheetFrame>
  );
}
