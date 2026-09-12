// Synthetic markup follows the public accountStatus-backed MyUnited renderer.
export function unitedSummaryHtml(identity:string):string {
 if(!/^[A-Za-z0-9]{2,32}$/.test(identity))throw Error('Synthetic account must follow the actual full-number contract');
 const p='app-components-MyUnited-AccountSummaryDetails-AccountSummary-accountSummary__';
 return '<div class="'+p+'accountSummaryContainer--fixture"><h3 class="'+p+'accountNumberHeading--fixture">ACCOUNT</h3><div class="'+p+'mpNumber--fixture"><span hidden>MileagePlus Number</span>'+identity+'<span>Card badge</span></div></div>';
}
