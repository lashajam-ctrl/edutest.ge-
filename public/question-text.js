(function(root){
  'use strict';
  function parse(value){
    return String(value==null?'':value).replace(/\r\n?/g,'\n').split(/\n[ \t]*\n/).map(function(block){
      var lines=block.split('\n').filter(function(line){return line.trim();});
      var cells=lines.map(function(line){return line.trim().split(/\t+| {2,}/).map(function(cell){return cell.trim();});});
      var columns=cells[0]&&cells[0].length;
      if(lines.length>=3&&columns>=2&&columns<=8&&cells.every(function(row){return row.length===columns&&row.every(Boolean);})&&cells.slice(1).every(function(row){return row.slice(1).every(function(cell){return /[0-9]/.test(cell);});}))return {kind:'table',headers:cells[0],rows:cells.slice(1)};
      return {kind:'text',text:block};
    });
  }
  function render(container,value){
    var doc=container.ownerDocument;
    container.textContent='';container.style.whiteSpace='pre-wrap';
    parse(value).forEach(function(block,index){
      if(block.kind==='text'){var paragraph=doc.createElement('div');paragraph.textContent=block.text;paragraph.style.overflowWrap='anywhere';paragraph.style.marginTop=index?'14px':'0';container.appendChild(paragraph);return;}
      var wrap=doc.createElement('div');wrap.style.cssText='max-width:100%;overflow-x:auto;margin:8px 0 16px;white-space:normal';
      var table=doc.createElement('table');table.setAttribute('aria-label','კითხვის მონაცემები');table.style.cssText='width:100%;border-collapse:collapse;font:inherit;font-size:min(.88em,clamp(14px,4.4vw,24px));text-align:left';
      var head=doc.createElement('thead'),tr=doc.createElement('tr');
      function cell(tag,text){var element=doc.createElement(tag);element.textContent=text;element.style.cssText='padding:8px clamp(4px,1vw,10px);border:1px solid var(--border,#d8d3d0);white-space:normal;overflow-wrap:anywhere;min-width:4.2em;line-height:1.4;vertical-align:top;font-size:inherit;'+(tag==='th'?'font-weight:700':'font-weight:500');return element;}
      block.headers.forEach(function(text){var th=cell('th',text);th.setAttribute('scope','col');tr.appendChild(th);});head.appendChild(tr);table.appendChild(head);
      var body=doc.createElement('tbody');block.rows.forEach(function(row){var line=doc.createElement('tr');row.forEach(function(text){line.appendChild(cell('td',text));});body.appendChild(line);});table.appendChild(body);wrap.appendChild(table);container.appendChild(wrap);
    });
  }
  root.EduTestQuestionText=Object.freeze({parse:parse,render:render});
})(globalThis);
