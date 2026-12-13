# Local SMILES workspace

Add your own molecule data here in either CSV or plain text format.

CSV format with a named SMILES column:
```
id,smiles,name,formula
ethanol,CCO,ethanol,C2H6O
aspirin,CC(=O)Oc1ccccc1C(=O)O,aspirin,C9H8O4
```

A one-column `smiles` CSV and CSV files with an ID column followed by SMILES are also accepted. For plain text, provide one SMILES per line.

Text format (one SMILES per line):
```
CCO
CC(=O)Oc1ccccc1C(=O)O
c1ccccc1
```

The app's batch uploader accepts `.csv` and `.txt` files. It displays processed scores in the workspace and lets you download the complete results as CSV.

`smiles.csv` includes the original generated backbone series plus a curated block of 37 well-known drugs (`drug_001`–`drug_037`) spanning the activity classes used by the v2 model. The search box also offers these compounds as quick-pick examples.
