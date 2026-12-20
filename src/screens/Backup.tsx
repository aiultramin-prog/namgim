/** 백업(JSON·ZIP) · 복원(병합/교체) · 스냅샷 · CSV · v1 가져오기 */
import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLedger } from '../app/ledger';
import { useUI } from '../app/ui';
import { go } from '../app/router';
import { Icon } from '../ui/Icon';
import { AsyncButton, Money, Seg, errorMessage } from '../ui/kit';
import { fmtNum } from '../domain/money';
import { itemsCsv, expensesCsv } from '../domain/csv';
import { createSnapshot, downloadBlob, exportBackup, parseBackup, restoreBackup, restoreSnapshot, type ParsedBackup } from '../data/backup';
import { applyV1Import, parseV1, planV1Import, type V1ImportResult, type V1Plan } from '../data/importV1';
import { Page } from './More';

const REASON: Record<string, string> = {
  auto: '자동(하루 1회)',
  'before-import': '가져오기 직전',
  'before-restore': '복원 직전',
  'before-migration': '업데이트 직전',
  manual: '직접 만듦',
  'before-reset': '초기화 직전',
  'before-sync': '기기 연결 직전',
};

function stamp(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function Backup() {
  const { repo, db, data, calc, kind } = useLedger();
  const ui = useUI();
  const file = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<ParsedBackup | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const snaps = useLiveQuery(() => db.snapshots.orderBy('at').reverse().toArray(), [db]);

  const doExport = async (format: 'json' | 'zip') => {
    const r = await exportBackup(repo, format);
    downloadBlob(r.blob, r.filename);
    // 파일을 만든 뒤에만 '마지막 백업'을 기록한다(거래 데이터는 건드리지 않음)
    await repo.setMeta('lastBackupAt', new Date().toISOString());
    ui.toast(`${r.filename} 저장 · 물건 ${r.counts.items ?? 0}개`);
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const p = await parseBackup(new Uint8Array(await f.arrayBuffer()));
      setParsed(p);
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    } finally {
      if (file.current) file.current.value = '';
    }
  };

  const doRestore = async () => {
    if (!parsed) return;
    const ok = await ui.confirm({
      title: mode === 'replace' ? '지금 장부를 백업 내용으로 바꿀까요?' : '백업을 지금 장부에 합칠까요?',
      body:
        mode === 'replace'
          ? '현재 기록을 백업 파일 내용으로 교체해요. 직전 상태는 스냅샷으로 남겨 되돌릴 수 있어요.'
          : '없는 기록은 추가하고, 같은 기록은 더 최근에 고친 쪽을 남겨요. 직전 상태는 스냅샷으로 남아요.',
      ok: mode === 'replace' ? '교체' : '합치기',
      danger: mode === 'replace',
    });
    if (!ok) return;
    const s = await restoreBackup(repo, parsed, mode);
    setParsed(null);
    ui.toast(`복원 완료 · 추가 ${s.added} · 갱신 ${s.updated}${s.photos ? ` · 사진 ${s.photos}` : ''}`);
  };

  const csv = (name: string, text: string) => downloadBlob(new Blob([text], { type: 'text/csv;charset=utf-8' }), name);
  const day = calc.today.replace(/-/g, '');

  return (
    <Page title="백업·복원" sub={data.lastBackupAt ? `마지막 백업 ${stamp(data.lastBackupAt)}` : '아직 백업이 없어요'}>
      {kind === 'sample' ? (
        <div className="banner neutral">
          <Icon name="info" size={18} />
          <span className="grow">샘플 장부의 백업이에요. 파일 이름에 sample이 붙고, 내 장부와 섞이지 않아요.</span>
        </div>
      ) : null}
      <div className="backup-grid">
        <div className="card backup-card">
          <Icon name="download" size={26} />
          <b>JSON 백업</b>
          <p>거래·설정·변경 기록 전체. 가볍고 빠름.</p>
          <AsyncButton className="btn primary block" onClick={() => doExport('json')}>
            JSON 내보내기
          </AsyncButton>
        </div>
        <div className="card backup-card">
          <Icon name="image" size={26} />
          <b>ZIP 백업</b>
          <p>JSON + 대표 사진 원본까지 한 파일로.</p>
          <AsyncButton className="btn dark block" onClick={() => doExport('zip')}>
            ZIP 내보내기
          </AsyncButton>
        </div>
      </div>
      <p className="field-hint">내보내기는 읽기 전용으로 진행돼요. 백업 중에는 다른 저장을 잠시 기다리게 해 파일 안의 기록이 서로 어긋나지 않아요.</p>

      <section className="section">
        <div className="section-head">
          <h2>백업에서 복원</h2>
        </div>
        <div className="card">
          {!parsed ? (
            <>
              <button className="btn soft block" onClick={() => file.current?.click()}>
                <Icon name="upload" size={18} /> 백업 파일 고르기 (.json / .zip)
              </button>
              <p className="field-hint" style={{ marginBottom: 0 }}>
                파일을 먼저 검사해 보여 드리고, 확인을 누르기 전에는 아무것도 바뀌지 않아요.
              </p>
            </>
          ) : (
            <>
              <div className="kv-row">
                <span className="k">파일</span>
                <span className="v">
                  {parsed.file.ledger === 'sample' ? '샘플 장부' : '내 장부'} · {stamp(parsed.file.exportedAt as string)}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">내용</span>
                <span className="v">
                  물건 {fmtNum((parsed.file.data.items ?? []).length)} · 묶음 {fmtNum((parsed.file.data.lots ?? []).length)} · 지출 {fmtNum((parsed.file.data.expenses ?? []).length)}
                  {parsed.photos.size ? ` · 사진 ${parsed.photos.size}` : ''}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">무결성</span>
                <span className={`v ${parsed.checksumOk ? 'gain' : 'loss'}`}>{parsed.checksumOk ? '체크섬 일치' : '체크섬 불일치 — 복원할 수 없어요'}</span>
              </div>
              {parsed.file.ledger !== kind ? (
                <p className="field-hint warn">
                  {parsed.file.ledger === 'sample' ? '샘플 장부 백업을 내 장부에 복원하려고 해요. 가상 거래가 섞일 수 있어요.' : '내 장부 백업을 샘플 장부에 복원하려고 해요.'}
                </p>
              ) : null}
              <div className="field" style={{ marginTop: 12 }}>
                <Seg
                  value={mode}
                  onChange={setMode}
                  options={[
                    ['merge', '합치기'],
                    ['replace', '교체'],
                  ]}
                />
              </div>
              <div className="btn-row">
                <button className="btn soft" onClick={() => setParsed(null)}>
                  취소
                </button>
                <AsyncButton className={`btn ${mode === 'replace' ? 'danger' : 'primary'}`} onClick={doRestore} disabled={!parsed.checksumOk}>
                  {mode === 'replace' ? '교체 복원' : '합쳐서 복원'}
                </AsyncButton>
              </div>
            </>
          )}
          <input ref={file} type="file" accept=".json,.zip,application/json,application/zip" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>CSV 내보내기</h2>
        </div>
        <div className="list">
          <button className="list-row tap" onClick={() => csv(`namgim-items-${day}.csv`, itemsCsv(calc, data.categories))}>
            <span className="lead">
              <Icon name="file" size={20} />
            </span>
            <span className="grow">
              <span className="t" style={{ display: 'block' }}>
                물건 전체
              </span>
              <span className="s">원가·판매·수익 포함 · 엑셀에서 바로 열림</span>
            </span>
            <span className="end">
              <Icon name="download" size={18} />
            </span>
          </button>
          <button className="list-row tap" onClick={() => csv(`namgim-expenses-${day}.csv`, expensesCsv(data.expenses))}>
            <span className="lead">
              <Icon name="receipt" size={20} />
            </span>
            <span className="grow">
              <span className="t" style={{ display: 'block' }}>
                지출
              </span>
              <span className="s">날짜·항목·금액</span>
            </span>
            <span className="end">
              <Icon name="download" size={18} />
            </span>
          </button>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>기기 안 스냅샷</h2>
          <AsyncButton
            className="btn xs soft"
            onClick={async () => {
              await createSnapshot(repo, 'manual');
              ui.toast('지금 상태를 스냅샷으로 남겼어요');
            }}
          >
            지금 남기기
          </AsyncButton>
        </div>
        <div className="list">
          {(snaps ?? []).length === 0 ? <p className="field-hint" style={{ padding: '0 16px' }}>아직 스냅샷이 없어요.</p> : null}
          {(snaps ?? []).map((s) => (
            <div className="list-row" key={s.id}>
              <span className="lead">
                <Icon name="clock" size={18} />
              </span>
              <span className="grow">
                <span className="t" style={{ display: 'block' }}>
                  {stamp(s.at)}
                </span>
                <span className="s">
                  {REASON[s.reason] ?? s.reason} · 물건 {s.counts.items ?? 0}
                </span>
              </span>
              <AsyncButton
                className="btn xs ghost"
                onClick={async () => {
                  const ok = await ui.confirm({ title: '이 시점으로 되돌릴까요?', body: `${stamp(s.at)} 상태로 장부를 바꿔요. 지금 상태도 스냅샷으로 남겨요.`, ok: '되돌리기', danger: true });
                  if (!ok) return;
                  await restoreSnapshot(repo, s.id);
                  ui.toast('스냅샷으로 되돌렸어요');
                }}
              >
                되돌리기
              </AsyncButton>
            </div>
          ))}
        </div>
        <p className="field-hint">자동 스냅샷은 하루 한 번, 최근 7개를 기기 안에 보관해요. 기기를 잃어버리면 함께 사라지니 파일 백업도 해 두세요.</p>
      </section>
    </Page>
  );
}

// ───────────── v1 가져오기 ─────────────

export function ImportV1() {
  const { repo, kind, switchLedger } = useLedger();
  const ui = useUI();
  const file = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<V1Plan | null>(null);
  const [choice, setChoice] = useState<Record<string, 'v1' | 'v2'>>({});
  const [result, setResult] = useState<V1ImportResult | null>(null);
  const [text, setText] = useState('');

  const analyze = async (raw: string) => {
    try {
      const b = parseV1(raw);
      setPlan(await planV1Import(repo, b));
      setResult(null);
    } catch (e) {
      ui.toast(errorMessage(e), { kind: 'error' });
    }
  };

  if (kind !== 'main') {
    return (
      <Page title="기존 앱(v1) 데이터 가져오기">
        <div className="banner warn">
          <Icon name="shield" size={18} />
          <span className="grow">샘플 장부에는 가져올 수 없어요. 실제 데이터는 내 장부로만 들어가요.</span>
        </div>
        <button className="btn primary block" onClick={() => switchLedger('main')}>
          내 장부로 전환
        </button>
      </Page>
    );
  }

  const apply = async () => {
    if (!plan) return;
    const r = await applyV1Import(repo, plan, choice);
    setResult(r);
    setPlan(null);
    ui.toast(`가져오기 완료 · 새 물건 ${r.created} · 갱신 ${r.updated}`);
  };

  return (
    <Page title="기존 앱(v1) 데이터 가져오기" sub="기존 앱의 백업 JSON 파일을 읽어요. 기존 앱의 데이터는 건드리지 않아요.">
      {!plan && !result ? (
        <div className="card">
          <button className="btn primary block" onClick={() => file.current?.click()}>
            <Icon name="upload" size={18} /> v1 백업 파일 고르기
          </button>
          <div className="divider" />
          <textarea className="textarea" placeholder="또는 백업 JSON을 붙여넣기" value={text} onChange={(e) => setText(e.target.value)} style={{ minHeight: 100 }} />
          <button className="btn soft block" style={{ marginTop: 8 }} disabled={!text.trim()} onClick={() => analyze(text)}>
            분석하기
          </button>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) await analyze(await f.text());
              if (file.current) file.current.value = '';
            }}
          />
          <ul className="steps">
            <li>먼저 분석만 하고, 무엇이 추가·갱신될지 보여 드려요.</li>
            <li>가져오기 직전 상태를 스냅샷으로 남겨요.</li>
            <li>가져온 뒤 물건별 원가·수익과 전체 합계를 v1 값과 대조하고, 하나라도 다르면 전부 취소해요.</li>
            <li>v1에서 지운 기록은 삭제 기록으로 보관하고, 다시 가져와도 되살리지 않아요.</li>
          </ul>
        </div>
      ) : null}

      {plan ? (
        <>
          <div className="card">
            <div className="kicker">v1 백업 합계</div>
            <div className="kv-row">
              <span className="k">물건</span>
              <span className="v">
                {plan.totals.itemCount}개 (보유 {plan.totals.stockCount} · 판매 {plan.totals.soldCount})
              </span>
            </div>
            <div className="kv-row">
              <span className="k">확정수익</span>
              <span className="v">
                <Money value={plan.totals.realizedProfit} signed unit />
              </span>
            </div>
            <div className="kv-row">
              <span className="k">재고 원가</span>
              <span className="v">
                <Money value={plan.totals.stockCost} unit />
              </span>
            </div>
            <div className="kv-row">
              <span className="k">체감 보유금액</span>
              <span className="v">
                <Money value={plan.totals.felt} unit />
              </span>
            </div>
            <div className="kv-row">
              <span className="k">지출</span>
              <span className="v">
                {plan.totals.expenseCount}건 · <Money value={plan.totals.expenses} unit />
              </span>
            </div>
            <div className="kv-row">
              <span className="k">삭제 기록</span>
              <span className="v">{plan.tombstones}건 보존</span>
            </div>
          </div>
          <div className="card" style={{ marginTop: 10 }}>
            <div className="kicker">가져오면</div>
            <div className="kv-row">
              <span className="k">새로 추가</span>
              <span className="v">{plan.create.length}개</span>
            </div>
            <div className="kv-row">
              <span className="k">v1 내용으로 갱신</span>
              <span className="v">{plan.update.length}개</span>
            </div>
            <div className="kv-row">
              <span className="k">변화 없음</span>
              <span className="v">{plan.same}개</span>
            </div>
            <div className="kv-row">
              <span className="k">v2에서 지운 물건(되살리지 않음)</span>
              <span className="v">{plan.deletedInV2}개</span>
            </div>
            <div className="kv-row">
              <span className="k">v1에서 지워 휴지통으로</span>
              <span className="v">{plan.tombstoneHits.length}개</span>
            </div>
            <div className="kv-row">
              <span className="k">지출 추가</span>
              <span className="v">
                {plan.expensesCreate}건 (이미 있음 {plan.expensesSame})
              </span>
            </div>
            {plan.invalid.length ? <p className="field-hint loss">건너뜀: {plan.invalid.join(', ')}</p> : null}
          </div>
          {plan.conflicts.length ? (
            <section className="section">
              <div className="section-head">
                <h2>양쪽에서 바뀐 물건 {plan.conflicts.length}</h2>
              </div>
              {plan.conflicts.map(({ v1, existing }) => (
                <div className="card flat realloc-row" key={v1.id}>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <b className="ellipsis" style={{ display: 'block' }}>
                      {existing.name}
                    </b>
                    <small className="muted">남김에서 고친 뒤 v1에서도 바뀌었어요</small>
                  </div>
                  <Seg
                    value={choice[v1.id] ?? 'v2'}
                    onChange={(v) => setChoice({ ...choice, [v1.id]: v })}
                    options={[
                      ['v2', '남김 유지'],
                      ['v1', 'v1로'],
                    ]}
                  />
                </div>
              ))}
            </section>
          ) : null}
          <div className="btn-row" style={{ marginTop: 16 }}>
            <button className="btn soft" onClick={() => setPlan(null)}>
              취소
            </button>
            <AsyncButton className="btn primary" onClick={apply}>
              가져오기
            </AsyncButton>
          </div>
        </>
      ) : null}

      {result ? (
        <div className="card">
          <div className="row" style={{ gap: 10, marginBottom: 8 }}>
            <span className="ok-ring">
              <Icon name="check" size={20} stroke={2.6} />
            </span>
            <b>가져오기와 검증을 마쳤어요</b>
          </div>
          <div className="kv-row">
            <span className="k">추가 · 갱신 · 유지</span>
            <span className="v">
              {result.created} · {result.updated} · {result.keptV2}
            </span>
          </div>
          <div className="kv-row">
            <span className="k">휴지통으로(v1 삭제)</span>
            <span className="v">{result.trashed}</span>
          </div>
          <div className="kv-row">
            <span className="k">검증한 물건</span>
            <span className="v">{result.verified.items}개 일치</span>
          </div>
          <div className="kv-row">
            <span className="k">확정수익 대조</span>
            <span className="v">
              <Money value={result.verified.realizedProfit} signed unit />
            </span>
          </div>
          <div className="kv-row">
            <span className="k">재고 원가 대조</span>
            <span className="v">
              <Money value={result.verified.stockCost} unit />
            </span>
          </div>
          <div className="kv-row">
            <span className="k">체감 보유금액 대조</span>
            <span className="v">
              <Money value={result.verified.felt} unit />
            </span>
          </div>
          <button className="btn primary block" style={{ marginTop: 12 }} onClick={() => go('/')}>
            홈으로
          </button>
        </div>
      ) : null}
    </Page>
  );
}
