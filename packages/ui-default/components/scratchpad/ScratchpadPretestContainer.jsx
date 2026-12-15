import { Allotment } from 'allotment';
import { AnsiUp } from 'ansi_up';
import React from 'react';
import { connect } from 'react-redux';
import Icon from 'vj/components/react/IconComponent';
import { i18n } from 'vj/utils';
import DataInput from './DataInputComponent';
import Panel from './PanelComponent';

const mapStateToProps = (state) => ({
  input: state.pretest.input,
  output: state.pretest.output,
  rid: state.pretest.rid,
});

const mapDispatchToProps = (dispatch) => ({
  handleDataChange(type, value) {
    dispatch({
      type: 'SCRATCHPAD_PRETEST_DATA_CHANGE',
      payload: {
        type,
        value,
      },
    });
  },
});

export default connect(mapStateToProps, mapDispatchToProps)(class ScratchpadPretestContainer extends React.PureComponent {
  render() {
    const copylc = document.documentElement.classList.contains('copylc-ui');
    return (
      <Panel
        title={(
          <span>
            <Icon name="edit" />
            {' '}
            {i18n(copylc ? 'copylc.editorTerminal' : 'Pretest')}
          </span>
        )}
      >
        <Allotment defaultSizes={copylc ? [40, 60] : undefined}>
          <DataInput
            title={i18n(copylc ? 'copylc.pretestInputPlaceholder' : 'Input')}
            value={this.props.input}
            onChange={(v) => this.props.handleDataChange('input', v)}
          />
          <DataInput
            title={i18n('Output')}
            value={new AnsiUp().ansi_to_html(this.props.output)}
            html
          />
        </Allotment>
      </Panel>
    );
  }
});
