import { useRef, useState } from 'react';
import { Icon } from './dashboard';
import { removePreviewRecord } from './preview';
import type { PreviewGroup } from './preview';
import type { DemoState, Navigate, Page } from './app';
import './preview.css';

type Row = { id: string; label: string; detail?: string };
type PreviewTitleRow = { id: string; description: string; party: string };

const groups: Record<PreviewGroup, { title: string; page: Page; add: string; consequence: string }> = {
  titles: { title: 'Lançamentos', page: 'financeiro', add: 'Novo lançamento', consequence: 'As baixas e o histórico do lançamento também serão retirados.' },
  clients: { title: 'Clientes', page: 'clientes', add: 'Ir para clientes', consequence: 'Os atendimentos, tarefas e lançamentos vinculados também serão retirados. As fichas de outras empresas que apontam para esta pagadora perderão esse vínculo.' },
  processes: { title: 'Atendimentos', page: 'servicos', add: 'Ir para atendimentos', consequence: 'Os lançamentos vinculados também serão retirados.' },
  tasks: { title: 'Tarefas', page: 'agenda', add: 'Ir para agenda', consequence: 'A tarefa será retirada da agenda desta demonstração.' },
};

export function PreviewDataPanel({ state, navigate, onUpdate }: {
  state: DemoState;
  navigate: Navigate;
  onUpdate: (edit: (state: DemoState) => DemoState) => Promise<void>;
}) {
  const [group, setGroup] = useState<PreviewGroup>('titles');
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<Row | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const selection = groups[group];
  const rows: Record<PreviewGroup, Row[]> = {
    titles: state.finance.titles.map((title: PreviewTitleRow) => ({ id: title.id, label: title.description, detail: title.party })),
    clients: state.operations.clients.map((client) => ({ id: client.id, label: client.name })),
    processes: state.operations.processes.map((process) => ({ id: process.id, label: process.title, detail: process.owner })),
    tasks: state.operations.tasks.map((task) => ({ id: task.id, label: task.title, detail: task.owner })),
  };
  const search = query.trim().toLocaleLowerCase('pt-BR');
  const visible = rows[group].filter((row) => `${row.label} ${row.detail ?? ''}`.toLocaleLowerCase('pt-BR').includes(search));

  async function remove() {
    if (!pending || removing) return;
    setRemoving(true);
    setError('');
    try {
      await onUpdate((current) => removePreviewRecord(current, group, pending.id));
      dialog.current?.close();
      setNotice('Registro retirado da demonstração.');
      searchInput.current?.focus();
    } catch {
      setError('Não foi possível retirar este registro. Tente novamente.');
    } finally {
      setRemoving(false);
    }
  }

  return <section className="panel preview-data" aria-labelledby="preview-data-heading">
    <div className="panel-heading">
      <div><h2 id="preview-data-heading">Dados da demonstração</h2><p>Cadastre exemplos nos módulos ou retire registros desta aba.</p></div>
      <button className="button button-secondary" onClick={() => navigate(selection.page, group === 'titles' ? { create: true } : undefined)}>
        {group === 'titles' && <Icon name="plus" size={16} />}{selection.add}
      </button>
    </div>
    <div className="preview-filters">
      <label htmlFor="preview-data-group"><span>Tipo de registro</span><select id="preview-data-group" value={group} onChange={(event) => {
        setGroup(event.target.value as PreviewGroup);
        setQuery('');
        setNotice('');
      }}>
        {Object.entries(groups).map(([key, value]) => <option key={key} value={key}>{value.title}</option>)}
      </select></label>
      <label htmlFor="preview-data-search"><span>Buscar registro</span>
        <input id="preview-data-search" ref={searchInput} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
    </div>
    <p className="preview-notice" role="status">{notice}</p>
    {visible.length ? <div className="table-scroll preview-records"><table className="data-table">
      <thead><tr><th scope="col">Registro</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead>
      <tbody>{visible.map((row) => <tr key={row.id}>
        <td><strong>{row.label}</strong>{row.detail && <small>{row.detail}</small>}</td>
        <td className="numeric"><button className="table-link" aria-label={`Retirar ${row.label}`} onClick={() => {
          setError('');
          setNotice('');
          setPending(row);
          dialog.current?.showModal();
        }}>Retirar</button></td>
      </tr>)}</tbody>
    </table></div> : <p className="empty">Nenhum registro encontrado.</p>}
    <dialog className="app-dialog" ref={dialog} aria-labelledby="preview-remove-heading" onCancel={(event) => { if (removing) event.preventDefault(); }}>
      <div className="dialog-heading">
        <div><h2 id="preview-remove-heading">Retirar registro?</h2><p>{pending?.label}</p></div>
        <button className="icon-button" aria-label="Fechar" disabled={removing} onClick={() => dialog.current?.close()}><Icon name="x" /></button>
      </div>
      <p className="preview-consequence">{selection.consequence}</p>
      {error && <p role="alert" className="preview-consequence">{error}</p>}
      <div className="dialog-actions">
        <button className="button button-secondary" disabled={removing} onClick={() => dialog.current?.close()}>Cancelar</button>
        <button className="button button-primary" disabled={removing} onClick={() => void remove()}>{removing ? 'Retirando…' : 'Retirar da demonstração'}</button>
      </div>
    </dialog>
  </section>;
}
