// distribute_eth_base.js
// npm install ethers@5 dotenv
require('dotenv').config();
const fs = require('fs');
const { ethers } = require('ethers');

const RPC = process.env.RPC_URL || 'https://mainnet.base.org';
const MASTER_PK = process.env.MASTER_PRIVATE_KEY;
const AMOUNT_PER_WALLET = process.env.AMOUNT_PER_WALLET ? process.env.AMOUNT_PER_WALLET : '0.00015';
const DRY_RUN = (process.env.DRY_RUN === 'true');
const DELAY_MS = process.env.DELAY_MS ? parseInt(process.env.DELAY_MS, 10) : 500;

if (!MASTER_PK) {
  console.error('Set MASTER_PRIVATE_KEY in .env and re-run.');
  process.exit(1);
}

const provider = new ethers.providers.JsonRpcProvider(RPC);

async function readTargets(file = 'wallets.txt') {
  if (!fs.existsSync(file)) {
    console.error(`Missing ${file} in cwd.`);
    process.exit(1);
  }
  const raw = fs.readFileSync(file, 'utf8');
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const targets = [];
  for (const line of lines) {
    // if line looks like private key (64 hex chars or 0x + 64) - derive address
    const cleaned = line.startsWith('0x') ? line.slice(2) : line;
    if (/^[0-9a-fA-F]{64}$/.test(cleaned)) {
      try {
        const w = new ethers.Wallet(line.startsWith('0x') ? line : '0x' + line);
        targets.push(w.address);
      } catch (e) {
        console.warn('Skipping invalid private key line (invalid format).');
      }
    } else if (/^0x[0-9a-fA-F]{40}$/.test(line.toLowerCase())) {
      targets.push(line);
    } else {
      console.warn('Skipping unrecognized line (not key nor address).');
    }
  }
  // dedupe
  return Array.from(new Set(targets));
}

async function main() {
  const targets = await readTargets('wallets.txt');
  if (targets.length === 0) {
    console.error('No valid target addresses found in wallets.txt');
    process.exit(1);
  }
  console.log(`Will top up ${targets.length} addresses (dry run: ${DRY_RUN})`);

  const masterWallet = new ethers.Wallet(MASTER_PK, provider);
  const masterAddr = await masterWallet.getAddress();
  console.log('Master address:', masterAddr);

  const masterBalance = await provider.getBalance(masterAddr);
  console.log('Master balance (ETH):', ethers.utils.formatEther(masterBalance));

  const valuePer = ethers.utils.parseEther(AMOUNT_PER_WALLET);
  const gasLimit = ethers.BigNumber.from(21000); // plain ETH transfer
  const gasPrice = await provider.getGasPrice();
  const estimatedGasCostPer = gasLimit.mul(gasPrice);
  const totalRequired = valuePer.mul(targets.length).add(estimatedGasCostPer.mul(targets.length));

  console.log('Amount per wallet (ETH):', AMOUNT_PER_WALLET);
  console.log('Current gasPrice (wei):', gasPrice.toString());
  console.log('Estimated gas cost per tx (ETH):', ethers.utils.formatEther(estimatedGasCostPer));
  console.log('Estimated total required (ETH):', ethers.utils.formatEther(totalRequired));

  if (masterBalance.lt(totalRequired)) {
    console.error('Master wallet does not have enough ETH to cover all transfers + gas. Aborting.');
    process.exit(1);
  }

  // start nonce management
  let nonce = await provider.getTransactionCount(masterAddr, 'latest');
  console.log('Starting nonce:', nonce);

  for (let i = 0; i < targets.length; i++) {
    const to = targets[i];
    console.log(`\n[${i+1}/${targets.length}] -> ${to}`);

    // re-fetch gas price to be a bit fresh
    let currentGasPrice = await provider.getGasPrice();

    const tx = {
      to,
      value: valuePer,
      gasLimit: gasLimit,
      gasPrice: currentGasPrice,
      nonce: nonce
    };

    if (DRY_RUN) {
      console.log(`[DRY RUN] would send ${AMOUNT_PER_WALLET} ETH to ${to} (nonce ${nonce}) gasPrice ${currentGasPrice.toString()}`);
    } else {
      try {
        const sent = await masterWallet.sendTransaction(tx);
        console.log('Tx sent:', sent.hash);
        const receipt = await sent.wait(1);
        console.log('Confirmed in block', receipt.blockNumber, 'gasUsed', receipt.gasUsed.toString());
      } catch (e) {
        console.error('Send failed:', (e && e.message) || e);
        // Don't abort — increment nonce and continue
      }
    }

    nonce = nonce + 1;
    // delay to avoid rate limits
    await new Promise(r => setTimeout(r, DELAY_MS));
  }

  console.log('\nDone.');
}

main().catch(err => {
  console.error('Fatal error:', err && err.message || err);
  process.exit(1);
});
