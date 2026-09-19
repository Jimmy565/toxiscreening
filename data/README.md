# Local SMILES workspace

Add your own molecule data here in either CSV or plain text format.

CSV format:
```
smiles
CCO
CC(=O)Oc1ccccc1C(=O)O
```

Text format (one SMILES per line):
```
CCO
CC(=O)Oc1ccccc1C(=O)O
c1ccccc1
```

The app's batch uploader accepts `.csv` and `.txt` files and treats the first CSV column as the structure input.
