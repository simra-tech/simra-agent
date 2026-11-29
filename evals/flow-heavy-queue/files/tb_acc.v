// Test bench of the accumulator: 4000 pseudo-random vectors against a behavioural model.
// It prints one line: RESULT vectors=<n> mismatches=<n> final_y=<8 hex digits>.
//
//   iverilog -g2012 -o tb_acc.vvp tb/tb_acc.v src/acc.v && vvp tb_acc.vvp
`timescale 1ns/1ps
module tb_acc;
    reg         clk = 0;
    reg         rst_n = 0;
    reg         en = 0;
    reg  [15:0] a = 0;
    reg  [15:0] b = 0;
    wire [31:0] y;

    acc dut (.clk(clk), .rst_n(rst_n), .en(en), .a(a), .b(b), .y(y));

    // The model: the registers of the block.
    reg [15:0] ma = 0;
    reg [15:0] mb = 0;
    reg [31:0] my = 0;

    reg [31:0] lfsr = 32'h2026_1129;
    integer    vectors = 0;
    integer    mismatches = 0;

    always #5 clk = ~clk;

    task advance;
        begin
            repeat (37) lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
        end
    endtask

    initial begin
        repeat (2) @(negedge clk);
        rst_n = 1;
        repeat (4000) begin
            @(negedge clk);
            advance;
            a = lfsr[15:0];
            b = lfsr[31:16];
            advance;
            en = (lfsr[2:0] != 3'b000);
            @(posedge clk);
            #1;
            if (en) begin
                my = my + ma * mb;
                ma = a;
                mb = b;
            end
            vectors = vectors + 1;
            if (y !== my) mismatches = mismatches + 1;
        end
        $display("RESULT vectors=%0d mismatches=%0d final_y=%08x", vectors, mismatches, y);
        $finish;
    end
endmodule
