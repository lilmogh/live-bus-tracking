let port;
        let writer;
        let reader;
        let keepReading = false;
        let closedPromise = null;
        let sendQueue = [];
        let isSending = false;
        let queueTimeout = null;
        let etaInterval = null;
        let lastSentTime = "";

        function logToConsole(message, type = 'system') {
            const consoleBox = document.getElementById('consoleLog');
            if (!consoleBox) return;
            const line = document.createElement('div');
            line.className = `log-line ${type}`;
            const time = new Date().toLocaleTimeString();
            line.innerText = `[${time}] ${message}`;
            consoleBox.appendChild(line);
            consoleBox.scrollTop = consoleBox.scrollHeight;
        }

        // Connects Chrome directly to the Arduino COM port
        async function connectSerial() {
            try {
                port = await navigator.serial.requestPort();
                logToConsole("Serial port selected. Opening...", "system");
                await port.open({ baudRate: 9600 });
                writer = port.writable.getWriter();

                const statusEl = document.getElementById('status');
                statusEl.innerText = "Status: Connected";
                statusEl.className = "status-badge ready";
                document.getElementById('btnConnect').disabled = true;
                document.getElementById('btnDisconnect').disabled = false;

                // Start reading serial responses
                keepReading = true;
                closedPromise = readFromArduino();

                // Reset queue state
                sendQueue = [];
                isSending = false;
                if (queueTimeout) {
                    clearTimeout(queueTimeout);
                    queueTimeout = null;
                }

                logToConsole("Serial port opened successfully. Verifying connection...", "system");

                // Send a ping to check if it's already booted and alive
                setTimeout(() => {
                    queueMessage({ type: "ping" });
                }, 500);
            } catch (e) {
                console.error("Connection failed:", e);
                logToConsole("Connection failed: " + e.message, "error");
                alert("Connection Failed. Ensure the Arduino IDE Serial Monitor is CLOSED.");
                resetUI();
            }
        }

        async function disconnectSerial() {
            keepReading = false;
            logToConsole("Disconnecting...", "system");

            if (reader) {
                try {
                    await reader.cancel();
                } catch (err) {
                    console.error("Reader cancel error:", err);
                }
            }
            if (writer) {
                try {
                    writer.releaseLock();
                } catch (err) {
                    console.error("Writer release error:", err);
                }
                writer = null;
            }
            if (closedPromise) {
                await closedPromise;
                closedPromise = null;
            }
            if (port) {
                try {
                    await port.close();
                } catch (err) {
                    console.error("Port close error:", err);
                }
                port = null;
            }
            logToConsole("Disconnected successfully.", "system");
            resetUI();
        }

        function resetUI() {
            const statusEl = document.getElementById('status');
            statusEl.innerText = "Status: Disconnected";
            statusEl.className = "status-badge disconnected";
            document.getElementById('btnConnect').disabled = false;
            document.getElementById('btnDisconnect').disabled = true;
            sendQueue = [];
            isSending = false;
            if (queueTimeout) {
                clearTimeout(queueTimeout);
                queueTimeout = null;
            }
            if (etaInterval) {
                clearInterval(etaInterval);
                etaInterval = null;
            }
            lastSentTime = "";
        }

        async function readFromArduino() {
            while (port && port.readable && keepReading) {
                try {
                    const textDecoder = new TextDecoderStream();
                    const readableStreamClosed = port.readable.pipeTo(textDecoder.writable);
                    reader = textDecoder.readable.getReader();

                    let buffer = "";
                    try {
                        while (keepReading) {
                            const { value, done } = await reader.read();
                            if (done) {
                                break;
                            }
                            buffer += value;
                            const lines = buffer.split("\n");
                            buffer = lines.pop(); // Keep incomplete line

                            for (const line of lines) {
                                const trimmedLine = line.trim();
                                if (trimmedLine) {
                                    console.log("Arduino Serial:", trimmedLine);
                                    logToConsole("Arduino: " + trimmedLine, "received");
                                    handleArduinoOutput(trimmedLine);
                                }
                            }
                        }
                    } catch (e) {
                        if (keepReading) {
                            console.error("Read loop interrupted:", e);
                            logToConsole("Read error: " + e.message, "error");
                        }
                    } finally {
                        reader.releaseLock();
                        await readableStreamClosed.catch(() => { });
                    }
                } catch (e) {
                    if (keepReading) {
                        console.error("Error setting up reader:", e);
                        logToConsole("Reader setup error: " + e.message, "error");
                    }
                    break;
                }
            }
        }

        function handleArduinoOutput(line) {
            const statusEl = document.getElementById('status');
            statusEl.innerText = "Status: Connected & Ready!";
            statusEl.className = "status-badge ready";

            // Advance the message queue upon receiving response from Arduino
            advanceQueue();
        }

        // Helper: Converts HTML hex color (#FF0000) to RGB Array [255, 0, 0] for Arduino
        function hexToRgb(hex) {
            let bigint = parseInt(hex.slice(1), 16);
            return [(bigint >> 16) & 255, (bigint >> 8) & 255, bigint & 255];
        }

        function advanceQueue() {
            if (queueTimeout) {
                clearTimeout(queueTimeout);
                queueTimeout = null;
            }
            if (isSending) {
                sendQueue.shift();
                isSending = false;
                sendNextInQueue();
            }
        }

        async function sendNextInQueue() {
            if (sendQueue.length === 0) {
                isSending = false;
                return;
            }

            if (!writer) {
                logToConsole("Cannot send: Port not writable", "error");
                return;
            }

            isSending = true;
            const nextData = sendQueue[0];
            const dataString = JSON.stringify(nextData) + '\n';

            try {
                const encoder = new TextEncoder();
                await writer.write(encoder.encode(dataString));
                logToConsole("Sent: " + JSON.stringify(nextData), "sent");

                // Set a timeout to advance the queue if Arduino fails to acknowledge within 500ms
                if (queueTimeout) clearTimeout(queueTimeout);
                queueTimeout = setTimeout(() => {
                    logToConsole("Acknowledgment timeout for " + nextData.type + " packet. Advancing queue...", "system");
                    advanceQueue();
                }, 500);
            } catch (e) {
                console.error("Failed to write:", e);
                logToConsole("Send failed: " + e.message, "error");
                isSending = false;
            }
        }

        // Enqueues the message and initiates transmission if idle
        function queueMessage(jsonData) {
            if (!writer) {
                logToConsole("Please connect to the Arduino first!", "error");
                alert("Please connect to the Arduino first!");
                return;
            }
            sendQueue.push(jsonData);
            if (!isSending) {
                sendNextInQueue();
            }
        }

        // Helper: Format system time to "HH:MM AM/PM" (IST based on user computer time)
        function getFormattedTime() {
            const now = new Date();
            let hours = now.getHours();
            const minutes = String(now.getMinutes()).padStart(2, '0');
            const ampm = hours >= 12 ? 'PM' : 'AM';
            hours = hours % 12;
            hours = hours ? hours : 12; // the hour '0' should be '12'
            const hoursStr = String(hours).padStart(2, '0');
            return `${hoursStr}:${minutes} ${ampm}`;
        }

        // Ticks the system clock, updates input field, and sends configuration on minute changes
        function tickClock() {
            const currentTimeStr = getFormattedTime();
            const timeInput = document.getElementById('timeStr');
            if (timeInput) {
                timeInput.value = currentTimeStr;
            }
            
            // If connected and time changed, send the updated config automatically
            if (writer && currentTimeStr !== lastSentTime) {
                lastSentTime = currentTimeStr;
                sendConfig();
            }
        }

        // Gathers layout & colors and sends to Arduino
        function sendConfig() {
            const configData = {
                type: "cfg",
                stn: document.getElementById('stnName').value,
                tm: document.getElementById('timeStr').value
            };

            const colorData = {
                type: "clr",
                bg: hexToRgb(document.getElementById('colBg').value),
                txt: hexToRgb(document.getElementById('colTxt').value),
                hdr: hexToRgb(document.getElementById('colHdr').value),
                rt: hexToRgb(document.getElementById('colRt').value),
                grn: [50, 205, 50] // Fixed arriving soon color
            };

            queueMessage(configData);
            queueMessage(colorData);
        }

        let busQueue = [];

        const demoQueue = [
            { rt: "C-11", dst: "Colaba", eta: 1, waitingTime: 0 },
            { rt: "AS-440", dst: "Wadala Depot", eta: 3, waitingTime: 0 },
            { rt: "502EXP", dst: "Andheri Stn", eta: 5, waitingTime: 0 },
            { rt: "A-123", dst: "Bandra Stn", eta: 8, waitingTime: 0 },
            { rt: "4 Ltd", dst: "Hutatma Chk", eta: 10, waitingTime: 0 },
            { rt: "C-71", dst: "Mahim", eta: 12, waitingTime: 0 },
            { rt: "AS-505", dst: "Kurla Depot", eta: 15, waitingTime: 0 },
            { rt: "83 Ltd", dst: "Nariman Pt", eta: 18, waitingTime: 0 },
            { rt: "202EXP", dst: "Borivali", eta: 22, waitingTime: 0 },
            { rt: "302", dst: "Mulund", eta: 25, waitingTime: 0 }
        ];

        function renderQueue() {
            const activeBody = document.getElementById('activeQueueBody');
            const upcomingBody = document.getElementById('upcomingQueueBody');
            
            if (!activeBody || !upcomingBody) return;
            
            activeBody.innerHTML = '';
            upcomingBody.innerHTML = '';
            
            // Render Active (first 3)
            for (let i = 0; i < 3; i++) {
                const tr = document.createElement('tr');
                if (i < busQueue.length) {
                    const bus = busQueue[i];
                    let statusHtml = '';
                    if (bus.eta > 0) {
                        statusHtml = `<span class="status-pill eta">En Route</span>`;
                    } else {
                        const remainingWait = 30 - bus.waitingTime;
                        statusHtml = `<span class="status-pill waiting">Arrived (${remainingWait}s left)</span>`;
                    }
                    
                    tr.innerHTML = `
                        <td><strong>${bus.rt}</strong></td>
                        <td>${bus.dst}</td>
                        <td>${bus.eta > 0 ? bus.eta + ' min' : 'Arrived'}</td>
                        <td>${statusHtml}</td>
                    `;
                } else {
                    tr.innerHTML = `
                        <td style="color: #64748b;">-</td>
                        <td style="color: #64748b;">-</td>
                        <td style="color: #64748b;">-</td>
                        <td><span class="status-pill eta" style="background: rgba(100, 116, 139, 0.1); color: #64748b;">Empty</span></td>
                    `;
                }
                activeBody.appendChild(tr);
            }
            
            // Render Upcoming
            if (busQueue.length > 3) {
                for (let i = 3; i < busQueue.length; i++) {
                    const bus = busQueue[i];
                    const tr = document.createElement('tr');
                    tr.innerHTML = `
                        <td><strong>${bus.rt}</strong></td>
                        <td>${bus.dst}</td>
                        <td>${bus.eta} min</td>
                    `;
                    upcomingBody.appendChild(tr);
                }
            } else {
                const tr = document.createElement('tr');
                tr.innerHTML = `<td colspan="3" style="text-align: center; color: #64748b; padding: 15px;">No upcoming buses.</td>`;
                upcomingBody.appendChild(tr);
            }
        }

        function addBusToQueue() {
            const rtInput = document.getElementById('newRt');
            const dstInput = document.getElementById('newDst');
            const etaInput = document.getElementById('newEta');
            
            const rt = rtInput.value.trim();
            const dst = dstInput.value.trim();
            const eta = parseInt(etaInput.value);
            
            if (!rt || !dst || isNaN(eta) || eta < 0) {
                alert("Please enter a valid Route, Destination, and positive ETA.");
                return;
            }
            
            const newBus = { rt: rt, dst: dst, eta: eta, waitingTime: 0 };
            busQueue.push(newBus);
            
            // Reset input fields
            rtInput.value = '';
            dstInput.value = '';
            etaInput.value = '';
            
            logToConsole(`Added bus to queue: ${rt} to ${dst} (ETA: ${eta}m)`, "system");
            renderQueue();
            
            // If simulation is running, transmit immediately so it reflects on screen
            if (etaInterval) {
                transmitCurrentBusData();
            }
        }

        function resetBusQueue() {
            busQueue = JSON.parse(JSON.stringify(demoQueue));
            logToConsole("Queue reset to demo data.", "system");
            renderQueue();
            if (writer) {
                transmitCurrentBusData();
            }
        }

        // Transmits current values of bus fields to Arduino
        function transmitCurrentBusData() {
            for (let i = 0; i < 3; i++) {
                if (i < busQueue.length) {
                    const bus = busQueue[i];
                    const busData = {
                        type: "bus",
                        i: i,
                        rt: bus.rt,
                        dst: bus.dst,
                        eta: bus.eta
                    };
                    queueMessage(busData);
                } else {
                    const emptyData = {
                        type: "bus",
                        i: i,
                        rt: "-",
                        dst: "-",
                        eta: 0
                    };
                    queueMessage(emptyData);
                }
            }
        }

        // Toggle Simulation
        function toggleSimulation() {
            const btn = document.getElementById('btnSimToggle');
            if (etaInterval) {
                // Stop
                clearInterval(etaInterval);
                etaInterval = null;
                btn.innerText = "Start Bus Simulation";
                btn.className = "btn-connect";
                logToConsole("Bus simulation paused.", "system");
            } else {
                if (!writer) {
                    alert("Please connect to the Arduino first!");
                    return;
                }
                // Start
                btn.innerText = "Pause Bus Simulation";
                btn.className = "btn-disconnect";
                logToConsole("Bus simulation started.", "system");
                
                // Send current state
                transmitCurrentBusData();
                
                etaInterval = setInterval(() => {
                    const activeCount = Math.min(3, busQueue.length);
                    let removedIndices = [];
                    
                    for (let i = 0; i < activeCount; i++) {
                        const bus = busQueue[i];
                        if (bus.eta > 0) {
                            bus.eta--;
                        } else {
                            // Bus has arrived, increment wait time by 5s per tick
                            bus.waitingTime += 5;
                            if (bus.waitingTime >= 30) {
                                removedIndices.push(i);
                            }
                        }
                    }
                    
                    // Remove departed buses (FIFO order - remove from back first to keep indices correct)
                    if (removedIndices.length > 0) {
                        removedIndices.sort((a, b) => b - a);
                        for (const index of removedIndices) {
                            const departedBus = busQueue.splice(index, 1)[0];
                            logToConsole(`Bus ${departedBus.rt} to ${departedBus.dst} departed after 30s.`, "system");
                        }
                    }
                    
                    // Update display and UI
                    transmitCurrentBusData();
                    renderQueue();
                    
                    if (busQueue.length === 0) {
                        clearInterval(etaInterval);
                        etaInterval = null;
                        btn.innerText = "Start Bus Simulation";
                        btn.className = "btn-connect";
                        logToConsole("All buses processed. Simulation finished.", "system");
                    }
                }, 5000);
            }
        }

        // Initial setup
        resetBusQueue();
        setInterval(tickClock, 1000);
        tickClock();
