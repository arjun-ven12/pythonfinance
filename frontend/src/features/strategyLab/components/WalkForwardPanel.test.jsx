import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import WalkForwardPanel from './WalkForwardPanel';

describe('walk-forward methodology and missing measurements', () => {
  it('discloses compounding and does not display missing path metrics as zero', () => {
    render(<WalkForwardPanel result={{ walkForwardRun: {
      oosReturn: 0, oosSharpe: null, oosDrawdown: null,
      summaryJson: { aggregationMethod: 'COMPOUNDED_DISJOINT_TEST_WINDOWS', trainingMethod: 'TRAIN_ONLY_PARAMETER_SELECTION' },
    } }} />);
    expect(screen.getByText('Compounded OOS return').nextElementSibling).toHaveTextContent('0.00%');
    expect(screen.getByText('OOS Sharpe').nextElementSibling).toHaveTextContent('Not measured');
    expect(screen.getByText('OOS drawdown').nextElementSibling).toHaveTextContent('Not measured');
    expect(screen.getByText(/selected using training data only/)).toBeInTheDocument();
  });
  it('identifies saved legacy metrics that need a new run', () => {
    render(<WalkForwardPanel result={{ walkForwardRun: { oosReturn: 25, summaryJson: {} } }} />);
    expect(screen.getByText(/Legacy OOS return/)).toBeInTheDocument();
    expect(screen.getByText(/no parameters are fitted automatically/)).toBeInTheDocument();
  });
});
