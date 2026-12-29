import { randomUuid } from "./random_uuid.js";

export function renderChoiceResult(container, entry, lang) {
  const zh = lang.startsWith('zh');
  const captions = zh ? {answered: '你的回答', skipped: '已跳过', cancelled: '已取消'} :
    {answered: 'Your answer', skipped: 'Skipped', cancelled: 'Cancelled'};
  const result = document.createElement('div');
  result.className = 'agent-choice-result';
  const question = document.createElement('strong');
  question.textContent = entry.text;
  const caption = document.createElement('small');
  caption.textContent = captions[entry.status];
  result.append(question, caption);
  if (entry.status === 'answered') {
    const answer = document.createElement('p');
    answer.textContent = entry.reply;
    result.append(answer);
  }
  const hadFocus = container.contains(document.activeElement);
  container.replaceChildren(result);
  if (hadFocus) {
    result.tabIndex = -1;
    result.focus({preventScroll: true});
  }
}

/* A live question belongs to the current tool call. It cannot survive stop,
 * reconnect or a restored transcript, and choosing is never command approval. */
export function requestAgentChoice({container, question, options, multiple = false, signal, lang = 'en', onSettled}) {
  signal?.throwIfAborted();
  const zh = lang.startsWith('zh');
  const copy = zh ? {hint: multiple ? '可多选，也可以补充说明。' : '选择一项，也可以直接填写其他答案。',
    other:'其他答案或补充说明', send:'确认选择', skip:'暂不选择'} :
    {hint: multiple ? 'Choose one or more options, or add your own answer.' : 'Choose an option, or write your own answer.',
    other:'Your own answer or additional details', send:'Continue', skip:'Skip'};
  const form = document.createElement('form'); form.className = 'agent-choice';
  const fieldset = document.createElement('fieldset');
  const legend = document.createElement('legend'); legend.textContent = question;
  const hint = document.createElement('p'); hint.className = 'field-hint'; hint.textContent = copy.hint;
  const name = `agent-choice-${randomUuid()}`;
  fieldset.append(legend, hint);
  const inputs = options.map((option, index) => {
    const label = document.createElement('label'); label.className = 'agent-choice-option';
    const input = document.createElement('input'); input.type = multiple ? 'checkbox' : 'radio'; input.name = name; input.value = String(index);
    const body = document.createElement('span');
    const title = document.createElement('strong'); title.textContent = option.label; body.append(title);
    if (option.description) { const description = document.createElement('small'); description.textContent = option.description; body.append(description); }
    label.append(input, body); fieldset.append(label); return input;
  });
  const other = document.createElement('details'); other.className = 'agent-choice-other';
  const toggle = document.createElement('summary'); toggle.textContent = copy.other;
  const draft = document.createElement('small'); draft.className = 'agent-choice-draft'; toggle.append(draft);
  const extra = document.createElement('textarea'); extra.rows = 2; extra.maxLength = 1000;
  extra.setAttribute('aria-label', copy.other);
  other.append(toggle, extra); fieldset.append(other);
  const actions = document.createElement('div'); actions.className = 'agent-actions';
  const send = document.createElement('button'); send.className = 'btn btn-primary'; send.type = 'submit'; send.textContent = copy.send; send.disabled = true;
  const skip = document.createElement('button'); skip.className = 'btn'; skip.type = 'button'; skip.textContent = copy.skip;
  actions.append(send, skip); form.append(fieldset, actions); container.replaceChildren(form);
  fieldset.tabIndex = -1; fieldset.focus({preventScroll:true});
  const sync = () => {
    const value = extra.value.trim();
    draft.textContent = value;
    send.disabled = !inputs.some(input => input.checked) && !value;
  };
  form.addEventListener('input', sync);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (answer, error) => {
      if (settled) return;
      settled = true; signal?.removeEventListener('abort', abort);
      const entry = {role: 'ask_user', text: question, status: error ? 'cancelled' : answer.status === 'answered' ? 'answered' : 'skipped'};
      if (entry.status === 'answered') entry.reply = [...answer.selected.map(index => options[index].label), answer.text].filter(Boolean).join('\n');
      renderChoiceResult(container, entry, lang);
      onSettled?.(entry);
      error ? reject(error) : resolve(answer);
    };
    const abort = () => finish(null, signal.reason || new DOMException('Aborted','AbortError'));
    form.addEventListener('submit', event => {
      event.preventDefault(); event.stopPropagation();
      const selected = inputs.flatMap((input,index) => input.checked ? [index] : []), text = extra.value.trim();
      if (selected.length || text) finish({status:'answered', selected, text});
    });
    skip.addEventListener('click', () => finish({status:'cancelled'}));
    signal?.addEventListener('abort', abort, {once:true});
    if (signal?.aborted) abort();
  });
}
