import type { Rule, RuleState } from '../shared/contracts.ts';
import { metricUnit } from '../shared/rule-presentation.ts';
import { dateTime, formatNumber, formatPrice } from './api.ts';
import { ruleObservation } from './rule-observation.ts';

export function RuleObservation({rule,state,currency}: {rule:Rule; state?:RuleState; currency:string}) {
  const observation = ruleObservation(rule,state);
  if (!observation) return null;
  const {value,quoteAt,evaluatedAt,text} = observation;
  const unit = metricUnit(rule.metric,currency);
  const exact = `${value} ${unit}`.trim();
  const displayed = rule.metric==='price' ? formatPrice(value) : formatNumber(value);
  return <div className="rule-observation" aria-label="最近一次后台判断">
    <span className="rule-observation__reading">
      {evaluatedAt ? <>后台 <time dateTime={evaluatedAt} title={evaluatedAt}>{dateTime(evaluatedAt)}</time> 检查</>
        : <>已检查 <time dateTime={quoteAt} title={quoteAt}>{dateTime(quoteAt)}</time> 的行情</>}
      <strong title={exact}>{displayed}{unit ? ` ${unit}` : ''}</strong>
    </span>
    <span>{text}{evaluatedAt && dateTime(evaluatedAt)!==dateTime(quoteAt) && <> · 行情 <time dateTime={quoteAt} title={quoteAt}>{dateTime(quoteAt)}</time></>}</span>
  </div>;
}
