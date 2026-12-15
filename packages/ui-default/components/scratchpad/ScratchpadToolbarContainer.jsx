import HistoryIcon from '@vscode/codicons/src/icons/history.svg?react';
import TerminalIcon from '@vscode/codicons/src/icons/terminal.svg?react';
import _ from 'lodash';
import React from 'react';
import { createPortal } from 'react-dom';
import { connect } from 'react-redux';
import Icon from 'vj/components/react/IconComponent';
import { getAvailableLangs, i18n, request } from 'vj/utils';
import Toolbar, {
  ToolbarButtonComponent as ToolbarButton,
  ToolbarItemComponent as ToolbarItem,
  ToolbarSplitComponent as ToolbarSplit,
} from './ToolbarComponent';

const mapStateToProps = (state) => ({
  pretestVisible: state.ui.pretest.visible,
  recordsVisible: state.ui.records.visible,
  isPosting: state.ui.isPosting,
  isRunning: state.pretest.isRunning,
  pretestWaitSec: state.ui.pretestWaitSec,
  submitWaitSec: state.ui.submitWaitSec,
  editorLang: state.editor.lang,
  editorCode: state.editor.code,
  pretestInput: state.pretest.input,
});

const mapDispatchToProps = (dispatch) => ({
  togglePanel(uiElement) {
    dispatch({
      type: 'SCRATCHPAD_UI_TOGGLE_VISIBILITY',
      payload: { uiElement },
    });
  },
  setEditorLanguage(lang) {
    dispatch({
      type: 'SCRATCHPAD_EDITOR_SET_LANG',
      payload: lang,
    });
  },
  postPretest(props, suppressAcknowledgement = false) {
    const req = request.post(UiContext.postSubmitUrl, {
      lang: props.editorLang,
      code: props.editorCode,
      input: [props.pretestInput],
      pretest: true,
    });
    dispatch({
      type: 'SCRATCHPAD_POST_PRETEST',
      payload: req,
      meta: { suppressAcknowledgement },
    });
  },
  postSubmit(props, actions) {
    const req = request.post(UiContext.postSubmitUrl, {
      lang: props.editorLang,
      code: props.editorCode,
    });
    if (actions) {
      void req.then(({ rid }) => {
        actions.dispatchEvent(new CustomEvent('copylc-submission-created', { detail: rid }));
      }, () => {});
    }
    dispatch({
      type: 'SCRATCHPAD_POST_SUBMIT',
      payload: req,
      meta: { suppressAcknowledgement: !!actions },
    });
  },
  loadSubmissions() {
    dispatch({
      type: 'SCRATCHPAD_RECORDS_LOAD_SUBMISSIONS',
      payload: request.get(UiContext.getSubmissionsUrl),
    });
  },
  tick() {
    dispatch({
      type: 'SCRATCHPAD_WAITING_TICK',
    });
  },
});

const availableLangs = getAvailableLangs(UiContext.pdoc.config.langs);
const keys = Object.keys(availableLangs);

export default connect(mapStateToProps, mapDispatchToProps)(class ScratchpadToolbarContainer extends React.PureComponent {
  constructor(props) {
    super(props);
    if (!availableLangs[this.props.editorLang]) {
      // preference not allowed
      const key = this.props.editorLang ? keys.filter((i) => availableLangs[i].pretest)
        .find((i) => availableLangs[i].pretest.split('.')[0] === this.props.editorLang.split('.')[0]) : '';
      this.props.setEditorLanguage(key || keys[0]);
    }
  }

  componentDidMount() {
    if (this.props.recordsVisible) this.props.loadSubmissions();
  }

  componentDidUpdate() {
    if (this.props.pretestWaitSec > 0 || this.props.submitWaitSec > 0) {
      setTimeout(() => this.props.tick(), 1000);
    }
  }

  render() {
    let canUsePretest = UiContext.pdoc.config?.type === 'default';
    const langInfo = availableLangs[this.props.editorLang];
    if (UiContext.pdoc.config?.type === 'remote_judge' && langInfo) {
      if (langInfo.pretest) canUsePretest = true;
      if (langInfo.validAs && !langInfo.hidden) canUsePretest = true;
    }
    if (langInfo?.pretest === false) canUsePretest = false;
    const actions = document.querySelector('[data-copylc-editor-actions]');
    const language = document.querySelector('[data-copylc-editor-language]');
    if (actions && language) {
      const action = (label, key, properties, icon) => (
        <ToolbarButton
          {...properties}
          type="button"
          tabIndex={properties.disabled ? -1 : 0}
          aria-disabled={properties.disabled || undefined}
          aria-label={label}
          data-copylc-editor-hint={`${label} (${key})`}
          data-global-hotkey={key.toLowerCase()}
        >{icon}</ToolbarButton>
      );
      return (
        <>
          {createPortal(<>
            {UiContext.canViewRecord && action(i18n('Records'), 'Alt+R', {
              activated: this.props.recordsVisible,
              'aria-pressed': this.props.recordsVisible,
              onClick: () => this.props.togglePanel('records'),
            }, <HistoryIcon aria-hidden="true" />)}
            {canUsePretest && action(i18n('copylc.editorTerminal'), 'Alt+P', {
              activated: this.props.pretestVisible,
              'aria-pressed': this.props.pretestVisible,
              onClick: () => this.props.togglePanel('pretest'),
            }, <TerminalIcon aria-hidden="true" />)}
            {canUsePretest && action(i18n('Run Pretest'), 'F9', {
              disabled: this.props.isPosting || this.props.isRunning || !!this.props.pretestWaitSec,
              className: 'scratchpad__toolbar__pretest',
              onClick: () => this.props.postPretest(this.props, true),
            }, <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" aria-hidden="true">
              <path d="M4.5 2.75 13 8l-8.5 5.25Z" />
            </svg>)}
            {action(i18n('Submit'), 'F10', {
              disabled: this.props.isPosting || !!this.props.submitWaitSec,
              className: 'scratchpad__toolbar__submit',
              onClick: () => this.props.postSubmit(this.props, actions),
            }, <span className="icon icon-send" aria-hidden="true" />)}
          </>, actions)}
          {createPortal(this.renderLanguage(), language)}
        </>
      );
    }
    return (
      <Toolbar>
        {canUsePretest && (
          <ToolbarButton
            disabled={this.props.isPosting || this.props.isRunning || !!this.props.pretestWaitSec}
            className="scratchpad__toolbar__pretest"
            onClick={() => this.props.postPretest(this.props)}
            data-global-hotkey="f9"
            data-tooltip={`${i18n('Pretest Your Code')} (F9)`}
          >
            <Icon name="debug" />
            {' '}
            {i18n('Run Pretest')}
            {' '}
            {this.props.pretestWaitSec ? `(${this.props.pretestWaitSec}s)` : '(F9)'}
          </ToolbarButton>
        )}
        <ToolbarButton
          disabled={this.props.isPosting || !!this.props.submitWaitSec}
          className="scratchpad__toolbar__submit"
          onClick={() => this.props.postSubmit(this.props)}
          data-global-hotkey="f10"
          data-tooltip={`${i18n('Submit Your Code')} (F10)`}
        >
          <Icon name="play" />
          {' '}
          {i18n('Submit Solution')}
          {' '}
          {this.props.submitWaitSec ? `(${this.props.submitWaitSec}s)` : '(F10)'}
        </ToolbarButton>
        <ToolbarButton
          data-global-hotkey="alt+q"
          data-tooltip={`${i18n('Quit Scratchpad')} (Alt+Q)`}
          name="problem-sidebar__quit-scratchpad"
        >
          <Icon name="close" />
          {' '}
          {i18n('Exit')}
          {' '}
          (Alt+Q)
        </ToolbarButton>
        <ToolbarItem>
          {this.renderLanguage()}
        </ToolbarItem>
        <ToolbarSplit />
        {canUsePretest && (
          <ToolbarButton
            activated={this.props.pretestVisible}
            onClick={() => this.props.togglePanel('pretest')}
            data-global-hotkey="alt+p"
            data-tooltip={`${i18n('Toggle Pretest Panel')} (Alt+P)`}
          >
            <Icon name="edit" />
            {' '}
            {i18n('Pretest')}
          </ToolbarButton>
        )}
        {UiContext.canViewRecord && (
          <ToolbarButton
            activated={this.props.recordsVisible}
            onClick={() => this.props.togglePanel('records')}
            data-global-hotkey="alt+r"
            data-tooltip={`${i18n('Toggle Records Panel')} (Alt+R)`}
          >
            <Icon name="flag" />
            {' '}
            {i18n('Records')}
          </ToolbarButton>
        )}
      </Toolbar>
    );
  }

  renderLanguage() {
    return (
      <select
        className="select"
        disabled={this.props.isPosting}
        value={this.props.editorLang}
        onChange={(ev) => this.props.setEditorLanguage(ev.target.value)}
      >
        {_.map(availableLangs, (val, key) => (
          <option value={key} key={key}>{val.display}</option>
        ))}
      </select>
    );
  }
});
