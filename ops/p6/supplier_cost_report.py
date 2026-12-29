"""Read-only Actual Cost export reconciliation. No provider requests or DB writes."""
import argparse
import csv
from datetime import date
from decimal import Decimal, localcontext
import hashlib
import json
from pathlib import Path
import re

MAX_BYTES = 100_000_000
FIELDS = ("resourceid","meterid","date","quantity","unitofmeasure","effectiveprice","costinbillingcurrency","billingcurrency","chargetype")
DECIMAL = re.compile(r"[+-]?[0-9]{1,18}(?:\.[0-9]{1,18})?\Z")
RESOURCE = re.compile(r"/subscriptions/[a-f0-9-]{36}/resourcegroups/[^/]+/providers/[^/]+/.+\Z")

def number(value):
    if not DECIMAL.fullmatch(value):
        raise ValueError("Invalid supplier decimal")
    return Decimal(value)

def report(path, resources, start, end):
    path = Path(path)
    if not path.is_file() or path.stat().st_size > MAX_BYTES or not start < end:
        raise ValueError("Invalid export bounds")
    if not isinstance(resources,list) or not 1 <= len(resources) <= 200 or not all(isinstance(x,str) and RESOURCE.fullmatch(x.lower()) for x in resources):
        raise ValueError("Exact approved resource IDs required")
    allowed = {x.lower() for x in resources}
    if len(allowed) != len(resources):
        raise ValueError("Duplicate resource")
    # Hash exact bytes before and after reading; no silent partial/revised export.
    def digest():
        with path.open("rb") as f:
            return hashlib.file_digest(f,"sha256").hexdigest()
    source = digest()
    groups = {}
    count = 0
    excluded = 0
    with localcontext() as ctx:
        ctx.prec = 80
        with path.open(encoding="utf-8-sig",newline="") as f:
            reader = csv.DictReader(f)
            names = [name.strip().lower() for name in reader.fieldnames or []]
            if len(names)!=len(set(names)) or not set(FIELDS).issubset(names):
                raise ValueError("Actual Cost export columns unavailable")
            for raw in reader:
                count += 1
                if count>1_000_000 or None in raw or any(value is None for value in raw.values()):
                    raise ValueError("Invalid export row")
                row = dict(zip(names,raw.values()))
                resource=row["resourceid"].strip().lower()
                if resource not in allowed:
                    excluded+=1
                    continue
                day=date.fromisoformat(row["date"].strip())
                if not start<=day<end:
                    raise ValueError("Selected row outside period")
                currency=row["billingcurrency"].strip().upper()
                meter=row["meterid"].strip().lower()
                unit=row["unitofmeasure"].strip()
                charge=row["chargetype"].strip()
                if not re.fullmatch(r"[A-Z]{3}",currency) or not meter or not unit or not charge or any(len(x)>200 for x in (meter,unit,charge)):
                    raise ValueError("Missing supplier meter identity")
                quantity=number(row["quantity"].strip())
                cost=number(row["costinbillingcurrency"].strip())
                number(row["effectiveprice"].strip())
                key=(resource,meter,unit,currency,charge)
                group=groups.setdefault(key,[0,Decimal(0),Decimal(0)])
                group[0]+=1;group[1]+=quantity;group[2]+=cost
        if digest()!=source:
            raise ValueError("Export changed during report")
        totals={}
        output=[]
        for (resource,meter,unit,currency,charge),(rows,quantity,cost) in sorted(groups.items()):
            totals[currency]=totals.get(currency,Decimal(0))+cost
            output.append({"resourceId":resource,"meterId":meter,"unit":unit,"currency":currency,"chargeType":charge,
                           "rows":rows,"quantity":format(quantity,"f"),"cost":format(cost,"f")})
    return {"version":"actual-cost-snapshot-v1","sourceSha256":source,"start":start.isoformat(),"endExclusive":end.isoformat(),
            "rows":count,"excludedRows":excluded,"groups":output,"totalsByCurrency":{k:format(v,"f") for k,v in sorted(totals.items())},
            "resourcesWithoutRows":sorted(allowed-{key[0] for key in groups})}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("export")
    parser.add_argument("--resources",required=True)
    parser.add_argument("--start",required=True)
    parser.add_argument("--end",required=True)
    args=parser.parse_args()
    manifest=Path(args.resources)
    if manifest.stat().st_size>100_000:
        raise ValueError("Resource list too large")
    print(json.dumps(report(args.export,json.loads(manifest.read_text()),date.fromisoformat(args.start),date.fromisoformat(args.end)),indent=2))

if __name__=="__main__":
    main()
